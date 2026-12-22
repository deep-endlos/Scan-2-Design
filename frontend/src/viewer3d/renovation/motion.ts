import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import type { OperationConfig, ToolConfig } from "./config";

/**
 * Work poses for the supplied skeleton. Only an "Idle" clip was delivered, so the
 * arms, spine and legs are posed here in code on top of it. All positions are in
 * the character's own space: metres at 1.75 m tall, +Z forward, +X its left.
 */
const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const GRIP = v(0.012, 0.078, 0.034);

function basis(x: Vector3, y: Vector3) {
  const m = new Matrix();
  Matrix.FromXYZAxesToRef(x, y, Vector3.Cross(x, y), m);
  return Quaternion.FromRotationMatrix(m);
}
const turn = (q: Quaternion, p: Vector3) =>
  p.applyRotationQuaternionToRef(q, new Vector3());

/** Tool pose in the hand, in metres; also where its contact point ends up. */
export function holdTool(tool: ToolConfig) {
  const rotation = basis(
    v(1, 0, 0),
    Vector3.Normalize(v(...tool.workInHand)),
  ).multiply(Quaternion.Inverse(basis(v(...tool.along), v(...tool.work))));
  const position = GRIP.subtract(
    turn(rotation, v(...tool.grip).scale(tool.scale)),
  );
  const contact = position.add(
    turn(rotation, v(...tool.contact).scale(tool.scale)),
  );
  return { rotation, position, contact };
}

export function makeRig(find: (name: string) => TransformNode | undefined) {
  const joint = (name: string) => {
    const node = find("mixamorig:" + name);
    if (!node?.rotationQuaternion) throw Error("Worker is missing " + name);
    return node;
  };
  const j = Object.fromEntries(
    [
      "Hips",
      "Spine",
      "Spine1",
      "Spine2",
      "Neck",
      "RightArm",
      "RightForeArm",
      "RightHand",
      "RightHandIndex1",
      "RightHandIndex2",
      "RightHandIndex3",
      "RightHandThumb1",
      "LeftArm",
      "LeftForeArm",
      "LeftHand",
      "RightUpLeg",
      "RightLeg",
      "RightFoot",
      "RightToeBase",
      "LeftUpLeg",
      "LeftLeg",
      "LeftFoot",
      "LeftToeBase",
    ].map((name) => [name, joint(name)]),
  );
  const bones = Object.values(j);
  const hipsRest = j.Hips!.position.clone();
  /** Global pose below the loader's root, which only converts handedness. */
  function pose(node: TransformNode): { p: Vector3; q: Quaternion; s: number } {
    const parent = node.parent as TransformNode | null;
    if (!parent || node.name === "__root__")
      return { p: v(0, 0, 0), q: Quaternion.Identity(), s: 1 };
    const g = pose(parent);
    return {
      p: g.p.add(turn(g.q, node.position.scale(g.s))),
      q: g.q.multiply(node.rotationQuaternion ?? Quaternion.Identity()),
      s: g.s * node.scaling.x,
    };
  }
  function setGlobal(node: TransformNode, q: Quaternion) {
    node.rotationQuaternion = Quaternion.Inverse(
      pose(node.parent as TransformNode).q,
    )
      .multiply(q)
      .normalize();
  }
  function rotate(node: TransformNode, by: Quaternion) {
    setGlobal(node, by.multiply(pose(node).q));
  }
  function aim(node: TransformNode, child: TransformNode, to: Vector3) {
    const from = pose(node).p;
    const by = new Quaternion();
    Quaternion.FromUnitVectorsToRef(
      Vector3.Normalize(pose(child).p.subtract(from)),
      Vector3.Normalize(to.subtract(from)),
      by,
    );
    rotate(node, by);
  }
  /** Two-bone reach; a target that is too far is approached, never stretched to. */
  function reach(
    upper: TransformNode,
    lower: TransformNode,
    end: TransformNode,
    target: Vector3,
    pole: Vector3,
  ) {
    const s = pose(upper).p,
      a = Vector3.Distance(s, pose(lower).p),
      b = Vector3.Distance(pose(lower).p, pose(end).p);
    const line = target.subtract(s);
    const d = Math.max(
      Math.abs(a - b) + 0.01,
      Math.min(a + b - 0.004, line.length()),
    );
    const dir = Vector3.Normalize(line);
    const side = Vector3.Normalize(
      pole.subtract(dir.scale(Vector3.Dot(pole, dir))),
    );
    const x = (a * a - b * b + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a * a - x * x));
    aim(upper, lower, s.add(dir.scale(x)).add(side.scale(h)));
    aim(lower, end, s.add(dir.scale(d)));
  }
  const bend = (node: TransformNode, angle: number) =>
    rotate(node, Quaternion.RotationAxis(v(1, 0, 0), angle));
  /** Leans and twists the back until the right arm can reach the target. */
  function leanTo(target: Vector3) {
    const arm =
      Vector3.Distance(pose(j.RightArm!).p, pose(j.RightForeArm!).p) +
      Vector3.Distance(pose(j.RightForeArm!).p, pose(j.RightHand!).p);
    let left = 0.8;
    for (let i = 0; i < 6 && left > 0; i++) {
      const short = Vector3.Distance(pose(j.RightArm!).p, target) - arm + 0.012;
      if (short <= 0) return;
      const by = Math.min(left, short * 1.6);
      left -= by;
      rotate(j.Spine2!, Quaternion.RotationAxis(v(0, 1, 0), by * 0.5));
      bend(j.Spine!, by * 0.6);
      bend(j.Spine1!, by * 0.4);
      // Keep looking at the work.
      rotate(j.Neck!, Quaternion.RotationAxis(v(0, 1, 0), -by * 0.5));
      bend(j.Neck!, -by * 0.7);
    }
  }
  function fist(thumb: number, out = 0.36) {
    for (const [i, angle] of [1.15, 1.35, 0.9].entries())
      j["RightHandIndex" + (i + 1)]!.rotationQuaternion =
        Quaternion.RotationAxis(v(1, 0, 0), angle);
    j.RightHandThumb1!.rotationQuaternion = Quaternion.RotationAxis(
      v(0, 0, 1),
      -out,
    ).multiply(Quaternion.RotationAxis(v(1, 0, 0), thumb));
  }
  function kneel(lean: number) {
    const unit = pose(j.Hips!.parent as TransformNode).s;
    j.Hips!.position = v(0, 0.36, -0.12).scale(1 / unit);
    bend(j.Hips!, 0.3 * lean);
    bend(j.Spine!, 0.32 * lean);
    bend(j.Spine1!, 0.24 * lean);
    bend(j.Spine2!, 0.16 * lean);
    bend(j.Neck!, -0.45 * lean);
    for (const side of ["Right", "Left"] as const) {
      const x = side === "Right" ? -0.13 : 0.13;
      reach(
        j[side + "UpLeg"]!,
        j[side + "Leg"]!,
        j[side + "Foot"]!,
        v(x, 0.1, -0.26),
        v(0, 0.1, 1),
      );
      aim(j[side + "Foot"]!, j[side + "ToeBase"]!, v(x, 0.02, -0.6));
    }
    reach(
      j.LeftArm!,
      j.LeftForeArm!,
      j.LeftHand!,
      v(0.17, 0.2, 0.22),
      v(1, 0.3, -0.4),
    );
  }

  return {
    /**
     * @param t seconds into the work, or into the thumbs-up when done is set
     * @param weight 0 is the plain idle clip, 1 the full work pose
     * @param distance from the character to the wall, in character space
     */
    apply(
      motion: OperationConfig["motion"],
      hold: ReturnType<typeof holdTool>,
      t: number,
      weight: number,
      distance: number,
      done: boolean,
    ) {
      const floor = motion === "spread-floor" || motion === "tap";
      // The idle clip rewrites these every frame, so nothing accumulates.
      j.Hips!.position.copyFrom(hipsRest);
      // Straighten up from the floor for the thumbs-up.
      if (floor) kneel(done ? 1 - weight : 1);
      const idle = bones.map((b) => b.rotationQuaternion!.clone());
      const hand = j.RightHand!;
      if (done) {
        fist(0, 1.3);
        // The idle stance stands sideways; square the chest to the viewer.
        const across = pose(j.LeftArm!).p.subtract(pose(j.RightArm!).p);
        rotate(
          floor ? j.Spine! : j.Hips!,
          Quaternion.RotationAxis(v(0, 1, 0), Math.atan2(across.z, across.x)),
        );
        const s = pose(j.RightArm!).p;
        reach(
          j.RightArm!,
          j.RightForeArm!,
          hand,
          s.add(v(-0.1, 0, 0.36)),
          v(-0.7, -1, 0),
        );
        setGlobal(hand, basis(v(0, 1, 0), v(0.45, 0, 0.893)));
      } else {
        fist(0.5);
        // Hand axes: x along the grip, y the fingers. Contact is where the tool works.
        let x: Vector3, y: Vector3, contact: Vector3;
        if (motion === "roll") {
          const s = Math.sin(t * 5.6);
          bend(j.Spine!, 0.1 - 0.06 * s);
          x = v(0, 0.8, 0.6);
          y = v(0, -0.6, 0.8);
          contact = v(
            -0.1 + 0.1 * Math.sin(t * 1.4),
            1.42 + 0.24 * s,
            distance,
          );
        } else if (motion === "tap") {
          // Lift slowly, strike quickly.
          const p = (t * 2.3) % 1;
          const lift =
            p < 0.65
              ? Math.sin((p / 0.65) * (Math.PI / 2))
              : 1 - ((p - 0.65) / 0.35) ** 2;
          const a = lift * 0.75;
          x = v(0, Math.sin(a), Math.cos(a));
          y = v(0, -Math.cos(a), Math.sin(a));
          contact = v(-0.12, 0.005 + 0.2 * lift, 0.62);
        } else if (motion === "spread-floor") {
          x = v(1, 0, 0);
          y = v(0, -Math.SQRT1_2, Math.SQRT1_2);
          contact = v(
            -0.1 + 0.17 * Math.sin(t * 6),
            0.005,
            0.52 + 0.05 * Math.cos(t * 6),
          );
        } else {
          x = v(1, 0, 0);
          y = v(0, Math.SQRT1_2, Math.SQRT1_2);
          const s = Math.sin(t * 5.2);
          contact =
            motion === "smooth"
              ? v(-0.08 + 0.07 * Math.sin(t * 1.7), 1.36 + 0.2 * s, distance)
              : v(-0.1 + 0.16 * s, 1.3 + 0.06 * Math.cos(t * 5.2), distance);
        }
        const q = basis(x, y);
        const target = contact.subtract(turn(q, hold.contact));
        leanTo(target);
        reach(j.RightArm!, j.RightForeArm!, hand, target, v(-0.7, -1, -0.2));
        setGlobal(hand, q);
      }
      if (weight < 1)
        bones.forEach((b, i) => {
          b.rotationQuaternion = Quaternion.Slerp(
            idle[i]!,
            b.rotationQuaternion!,
            weight,
          );
        });
    },
  };
}
export type Rig = ReturnType<typeof makeRig>;
