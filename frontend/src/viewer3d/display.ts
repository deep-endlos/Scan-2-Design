import type { ScenePick } from "@scan-design/shared/contracts";

export const layerNames = {
  wall: "Walls",
  exterior: "Exterior walls",
  column: "Columns",
  beam: "Beams",
  opening: "Doors & windows",
  floor: "Floors",
  fixture: "Modeling fixtures",
  furniture: "Furniture",
  outdoor: "Outdoor areas",
  grid: "Floor grid",
};
export type Layer = keyof typeof layerNames;
export type DisplaySettings = {
  hidden: Partial<Record<Layer, boolean>>;
  wire: "off" | "white" | "black";
  performance: boolean;
  distance: "off" | "center" | "margin";
  walls: number;
  floors: number;
};
export const defaultDisplay: DisplaySettings = {
  hidden: {},
  wire: "off",
  performance: false,
  distance: "off",
  walls: 100,
  floors: 100,
};
export function visible(
  pick: ScenePick,
  display: DisplaySettings,
  exterior?: ReadonlySet<string>,
  wallSurface = false,
) {
  if (pick.kind === "ceiling") return true;
  // Niches pick as openings for editing, but their reveals are wall surfaces.
  if (display.hidden[wallSurface ? "wall" : pick.kind]) return false;
  return !(
    display.hidden.exterior &&
    (pick.kind === "wall" || pick.kind === "opening") &&
    exterior?.has(pick.id)
  );
}
