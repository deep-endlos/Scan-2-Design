import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import type { OperationConfig, ToolConfig } from "./config";

/**
 * Work animations for the supplied skeleton. No work clips were delivered, so the
 * whole body is animated here in code, each frame starting from the rest pose.
 * All positions are in the character's own space: metres at 1.75 m tall,
 * +Z forward, +X its left.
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
      "Head",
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
      "LeftHandIndex1",
      "LeftHandIndex2",
      "LeftHandIndex3",
      "LeftHandThumb1",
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
  // Read before anything has moved the skeleton.
  const rest = bones.map((b) => b.rotationQuaternion!.clone());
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
  const turnAbout = (node: TransformNode, axis: Vector3, angle: number) =>
    rotate(node, Quaternion.RotationAxis(axis, angle));
  const bend = (node: TransformNode, angle: number) =>
    turnAbout(node, v(1, 0, 0), angle);
  const at = (name: string) => pose(j[name]!).p;
  const soles = {
    Right: { foot: at("RightFoot"), toe: at("RightToeBase") },
    Left: { foot: at("LeftFoot"), toe: at("LeftToeBase") },
  };
  const unit = pose(j.Hips!.parent as TransformNode).s;
  const hipsAt = (p: Vector3) => {
    j.Hips!.position = p.scale(1 / unit);
  };
  /** Leans and twists the back until the right arm can reach the target. */
  function leanTo(target: Vector3) {
    const arm =
      Vector3.Distance(at("RightArm"), at("RightForeArm")) +
      Vector3.Distance(at("RightForeArm"), at("RightHand"));
    let left = 0.8;
    for (let i = 0; i < 6 && left > 0; i++) {
      const short = Vector3.Distance(at("RightArm"), target) - arm + 0.012;
      if (short <= 0) return;
      const by = Math.min(left, short * 1.6);
      left -= by;
      turnAbout(j.Spine2!, v(0, 1, 0), by * 0.5);
      bend(j.Spine!, by * 0.6);
      bend(j.Spine1!, by * 0.4);
      turnAbout(j.Neck!, v(0, 1, 0), -by * 0.5);
      bend(j.Neck!, -by * 0.7);
    }
  }
  /** Turns the head most of the way towards a point. */
  function look(target: Vector3, amount = 0.7) {
    const forward = turn(pose(j.Head!).q, v(0, 0, 1));
    const by = new Quaternion();
    Quaternion.FromUnitVectorsToRef(
      Vector3.Normalize(forward),
      Vector3.Normalize(target.subtract(at("Head"))),
      by,
    );
    rotate(j.Head!, Quaternion.Slerp(Quaternion.Identity(), by, amount));
  }
  /** Curls the fingers; thumb bends it in, out spreads it away. */
  function fist(side: "Right" | "Left", curl = 1, thumb = 0.5, out = 0.36) {
    for (const [i, angle] of [1.15, 1.35, 0.9].entries())
      j[side + "HandIndex" + (i + 1)]!.rotationQuaternion =
        Quaternion.RotationAxis(v(1, 0, 0), angle * curl);
    j[side + "HandThumb1"]!.rotationQuaternion = Quaternion.RotationAxis(
      v(0, 0, 1),
      side === "Right" ? -out : out,
    ).multiply(Quaternion.RotationAxis(v(1, 0, 0), thumb));
  }
  /** Left wrist to a point, fingers along y and the palm facing out of it. */
  function leftHand(
    target: Vector3,
    fingers: Vector3,
    palm: Vector3,
    pole = v(1, -0.6, -0.3),
  ) {
    reach(j.LeftArm!, j.LeftForeArm!, j.LeftHand!, target, pole);
    const y = Vector3.Normalize(fingers);
    const z = Vector3.Normalize(
      palm.subtract(y.scale(Vector3.Dot(palm, y))),
    );
    setGlobal(j.LeftHand!, basis(Vector3.Cross(y, z), y));
  }
  function handOnHip() {
    const hip = at("Hips");
    fist("Left", 0.6);
    leftHand(
      hip.add(v(0.22, 0.1, 0.02)),
      v(-0.2, -0.5, 0.85),
      v(-1, 0, 0),
      v(1, 0, -0.6),
    );
  }
  /**
   * Standing on planted feet, left one forward. The hips move by the offset and
   * the knees take up the difference.
   */
  function stand(offset: Vector3, hop = 0) {
    hipsAt(hipsRest.scale(unit).add(offset).add(v(0, hop, 0)));
    for (const side of ["Right", "Left"] as const) {
      const { foot, toe } = soles[side];
      const step = v(
        side === "Right" ? -0.05 : 0.05,
        hop,
        side === "Right" ? -0.09 : 0.11,
      );
      reach(
        j[side + "UpLeg"]!,
        j[side + "Leg"]!,
        j[side + "Foot"]!,
        foot.add(step),
        v(0, 0, 1),
      );
      aim(j[side + "Foot"]!, j[side + "ToeBase"]!, toe.add(step));
    }
  }
  /** Both knees down, back bent over the floor. */
  function kneel(offset: Vector3, lean: number) {
    hipsAt(v(0, 0.36, -0.12).add(offset));
    bend(j.Hips!, 0.3 * lean);
    bend(j.Spine!, 0.32 * lean);
    bend(j.Spine1!, 0.24 * lean);
    bend(j.Spine2!, 0.16 * lean);
    bend(j.Neck!, -0.35 * lean);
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
  }
  /** Puts the tool's contact point on the target, hand axes x and y. */
  function work(
    hold: ReturnType<typeof holdTool>,
    contact: Vector3,
    x: Vector3,
    y: Vector3,
  ) {
    fist("Right");
    const q = basis(x, y);
    const target = contact.subtract(turn(q, hold.contact));
    leanTo(target);
    reach(
      j.RightArm!,
      j.RightForeArm!,
      j.RightHand!,
      target,
      v(-0.7, -1, -0.2),
    );
    setGlobal(j.RightHand!, q);
    look(contact);
  }
  const flatOnFloor = (p: Vector3) => {
    fist("Left", 0.1, 0, 0.7);
    leftHand(p, v(-0.2, 0, 1), v(0, -1, 0), v(1, 0.2, -0.4));
  };

  const animations: Record<
    OperationConfig["motion"],
    (t: number, hold: ReturnType<typeof holdTool>, wall: number) => void
  > = {
    // Long up and down strokes: knees dip low, the body stretches up high.
    roll(t, hold, wall) {
      const s = Math.sin(t * 5.6);
      const up = 0.5 + 0.5 * s;
      stand(v(-0.04 + 0.08 * Math.sin(t * 1.4), -0.2 * (1 - up), 0.07 * up));
      bend(j.Spine!, 0.2 - 0.26 * up);
      handOnHip();
      work(
        hold,
        v(-0.1 + 0.1 * Math.sin(t * 1.4), 1.3 + 0.36 * s, wall),
        v(0, 0.8, 0.6),
        v(0, -0.6, 0.8),
      );
    },
    // One hand holds the paper while the other sweeps it down into a squat.
    smooth(t, hold, wall) {
      const p = (t * 1.1) % 1;
      const pull = p < 0.72;
      const down = pull
        ? (1 - Math.cos((p / 0.72) * Math.PI)) / 2
        : (1 + Math.cos(((p - 0.72) / 0.28) * Math.PI)) / 2;
      const off = pull ? 0 : 0.1 * Math.sin(((p - 0.72) / 0.28) * Math.PI);
      stand(v(-0.05, -0.04 - 0.4 * down, -0.04 * down));
      bend(j.Spine!, 0.24 * down);
      fist("Left", 0.05, 0, 0.8);
      leftHand(
        v(0.3, 1.34 - 0.34 * down, wall - 0.07),
        v(0, 1, 0),
        v(0, 0, 1),
      );
      work(
        hold,
        v(-0.14 + 0.07 * Math.sin(t * 1.7), 1.6 - 0.75 * down, wall - off),
        v(1, 0, 0),
        v(0, Math.SQRT1_2, Math.SQRT1_2),
      );
    },
    // Wide arcs of the trowel, weight swinging from one foot to the other.
    "spread-wall"(t, hold, wall) {
      const s = Math.sin(t * 4.4),
        c = Math.cos(t * 4.4);
      stand(v(0.13 * s - 0.02, -0.07 - 0.09 * s * s, 0));
      turnAbout(j.Spine1!, v(0, 1, 0), 0.2 * s);
      fist("Left", 0.05, 0, 0.8);
      leftHand(v(0.34, 1.08, wall - 0.07), v(0.3, 1, 0), v(0, 0, 1));
      const tilt = -0.6 * s;
      work(
        hold,
        v(-0.14 + 0.24 * s, 1.14 + 0.34 * c * c, wall),
        v(Math.cos(tilt), Math.sin(tilt), 0),
        v(
          -Math.sin(tilt) * Math.SQRT1_2,
          Math.cos(tilt) * Math.SQRT1_2,
          Math.SQRT1_2,
        ),
      );
    },
    // Kneeling on one hand, the whole back rocking with each sweep.
    "spread-floor"(t, hold) {
      const s = Math.sin(t * 4.8),
        c = Math.cos(t * 4.8);
      kneel(v(0.07 * s, 0.015 * c, 0.07 * c), 1.12 + 0.08 * c);
      turnAbout(j.Spine1!, v(0, 1, 0), 0.22 * s);
      flatOnFloor(v(0.24, 0.05, 0.4));
      work(
        hold,
        v(-0.14 + 0.24 * s, 0.005, 0.52 + 0.11 * c),
        v(1, 0, 0),
        v(0, -Math.SQRT1_2, Math.SQRT1_2),
      );
    },
    // Rise with the mallet, then drop the body into the strike.
    tap(t, hold) {
      // Lift slowly, strike quickly.
      const p = (t * 1.8) % 1;
      const lift =
        p < 0.65
          ? Math.sin((p / 0.65) * (Math.PI / 2))
          : 1 - ((p - 0.65) / 0.35) ** 2;
      const a = lift * 1.05;
      kneel(v(0, 0.08 * lift, -0.04 * lift), 1.15 - 0.55 * lift);
      turnAbout(j.Spine2!, v(0, 1, 0), -0.25 * lift);
      flatOnFloor(v(0.22, 0.05, 0.42));
      work(
        hold,
        v(-0.14 - 0.08 * lift, 0.005 + 0.55 * lift, 0.6 - 0.2 * lift),
        v(0, Math.sin(a), Math.cos(a)),
        v(0, -Math.cos(a), Math.sin(a)),
      );
    },
  };

  /** A pumping thumbs-up, with a little hop once upright. */
  function cheer(t: number) {
    const arc = (from: number, length: number) =>
      Math.sin(Math.max(0, Math.min(1, (t - from) / length)) * Math.PI);
    stand(v(0, -0.07 * arc(0.58, 0.17), 0), 0.12 * arc(0.3, 0.28));
    handOnHip();
    fist("Right", 1, 0, 1.3);
    const pump = 0.07 * Math.sin(Math.min(1, t / 0.7) * Math.PI * 2);
    reach(
      j.RightArm!,
      j.RightForeArm!,
      j.RightHand!,
      at("RightArm").add(v(-0.14, 0.05 + pump, 0.34)),
      v(-0.7, -1, 0),
    );
    setGlobal(j.RightHand!, basis(v(0, 1, 0), v(0.45, 0, 0.893)));
    turnAbout(j.Head!, v(0, 0, 1), 0.18 * Math.sin(Math.min(1, t / 0.5) * Math.PI / 2));
  }

  /** The last work pose, which the thumbs-up starts from. */
  let last: { bones: Quaternion[]; hips: Vector3 } | undefined;

  return {
    /**
     * @param t seconds into the work, or into the thumbs-up when done is set
     * @param weight how far the thumbs-up has taken over from the last work pose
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
      bones.forEach((b, i) => b.rotationQuaternion!.copyFrom(rest[i]!));
      j.Hips!.position.copyFrom(hipsRest);
      if (!done) {
        animations[motion](t, hold, distance);
        last = {
          bones: bones.map((b) => b.rotationQuaternion!.clone()),
          hips: j.Hips!.position.clone(),
        };
        return;
      }
      cheer(t);
      if (weight >= 1 || !last) return;
      bones.forEach((b, i) => {
        b.rotationQuaternion = Quaternion.Slerp(
          last!.bones[i]!,
          b.rotationQuaternion!,
          weight,
        );
      });
      j.Hips!.position = Vector3.Lerp(last.hips, j.Hips!.position, weight);
      // Blended legs can leave the ground; settle the lowest foot or knee on it.
      const gap =
        Math.min(
          at("RightFoot").y,
          at("LeftFoot").y,
          at("RightLeg").y,
          at("LeftLeg").y,
        ) - soles.Right.foot.y;
      if (gap > 0) j.Hips!.position.y -= gap / unit;
    },
  };
}
export type Rig = ReturnType<typeof makeRig>;
