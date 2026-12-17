import {
  type Level,
  type Opening,
  type Point,
  type CadEditableDraft,
} from "@scan-design/shared";
import { cadOpeningFit } from "@scan-design/shared/scene";
import { openingError } from "../editor2d/commands";
import { projection } from "../editor2d/cad-tools";

export const defaultNiche = {
  widthMm: 400,
  depthMm: 51,
  heightMm: 400,
  archHeightMm: 0,
  count: 1,
  spacingMm: 20,
  sillHeightMm: 1000,
};
export type NicheDimensions = typeof defaultNiche;

export function dimensions(o: Opening): NicheDimensions {
  const { count, spacingMm, depthMm, archHeightMm } = o.niche!;
  return {
    count,
    spacingMm,
    depthMm,
    archHeightMm,
    widthMm: o.widthMm,
    sillHeightMm: o.sillHeightMm,
    heightMm: (o.heightMm - (count - 1) * spacingMm) / count,
  };
}

export function makeNiche(
  d: NicheDimensions,
  id: string,
  wallId: string,
  offsetMm: number,
  side: "A" | "B",
): Opening {
  const { widthMm, sillHeightMm, heightMm, ...niche } = d;
  return {
    kind: "opening",
    id,
    wallId,
    offsetMm,
    widthMm,
    sillHeightMm,
    heightMm: heightMm * d.count + d.spacingMm * (d.count - 1),
    niche: { ...niche, side },
  };
}

export function nicheTarget(
  l: Level,
  p: Point,
  r: number,
  d: NicheDimensions,
  existing?: Opening,
  cad?: CadEditableDraft["level"],
) {
  const nodes = new Map(l.nodes.map((n) => [n.id, n]));
  // Compare distances to the actual wall skins. Centreline snapping loses
  // the sign of the pointer and can choose the thinner of two nearby walls.
  const host = l.walls
    .flatMap((wall) => {
      const a = nodes.get(wall.startNodeId),
        b = nodes.get(wall.endNodeId);
      if (!a || !b) return [];
      const hit = projection(p, { a, b });
      const half = wall.thicknessMm / 2;
      if (!hit || hit.distance > half + r) return [];
      const nx = -hit.d.y,
        ny = hit.d.x;
      const signed = (p.x - hit.point.x) * nx + (p.y - hit.point.y) * ny;
      const sign =
        Math.abs(signed) < 1e-6 && existing?.wallId === wall.id
          ? existing.niche?.side === "B"
            ? -1
            : 1
          : signed < 0
            ? -1
            : 1;
      const x = hit.point.x + sign * nx * half,
        y = hit.point.y + sign * ny * half;
      return [
        {
          ...hit,
          wall,
          half,
          nx,
          ny,
          sign,
          x,
          y,
          gap: Math.hypot(x - p.x, y - p.y),
        },
      ];
    })
    .sort((a, b) => a.gap - b.gap)[0];
  if (!host) return;
  const { wall, half, sign, nx, ny } = host;
  const offset = Math.max(
    half,
    Math.min(
      host.length - half - d.widthMm,
      Math.round(host.station - d.widthMm / 2),
    ),
  );
  const opening = makeNiche(
    d,
    existing?.id ?? "preview",
    wall.id,
    offset,
    sign > 0 ? "A" : "B",
  );
  let error = openingError(l, opening);
  if (!error && cad) {
    const fit = cadOpeningFit(cad, {
      ...opening,
      vertical: {
        status: "user_confirmed",
        datum: "level_floor",
        bottomMm: opening.sillHeightMm,
        topMm: opening.sillHeightMm + opening.heightMm,
        sourceRefs: [],
        confirmationId: "preview",
      },
    });
    if (!fit || fit.conflicts.length)
      error = "Choose a span clear of other openings and structures.";
  }
  const at = (u: number, depth: number) => ({
    x: host.x + (offset + u - host.station) * host.d.x - sign * nx * depth,
    y: host.y + (offset + u - host.station) * host.d.y - sign * ny * depth,
  });
  const points = [
    at(0, 0),
    at(0, d.depthMm),
    at(d.widthMm, d.depthMm),
    at(d.widthMm, 0),
  ];
  return {
    opening,
    valid: !error,
    error,
    points,
    endClearance: host.length - offset - d.widthMm,
  };
}
