import { useMemo } from "react";
import type {
  FloorplanDocument,
  ScenePick,
  SceneSelection,
} from "@scan-design/shared";
import { buildSceneModel } from "@scan-design/shared/scene";
import type { PlanSelection } from "../editor2d";
import { Viewer3D } from "../viewer3d";

export function fromPick(pick: ScenePick): PlanSelection {
  if (pick.kind === "floor" || pick.kind === "ceiling")
    return { type: "room", id: pick.id };
  if (pick.kind === "column" || pick.kind === "beam")
    return { type: "structural", id: pick.id };
  return { type: pick.kind === "wall" ? "wall" : "opening", id: pick.id };
}

function mapSelection(
  document: FloorplanDocument,
  selection: PlanSelection | null,
): SceneSelection | null {
  if (!selection) return null;
  const { type, id } = selection;
  for (const level of document.levels) {
    const identity = { id, levelId: level.id };
    if (type === "wall" && level.walls.some((wall) => wall.id === id))
      return { kind: type, ...identity };
    if (type === "room" && level.rooms.some((room) => room.id === id))
      return { kind: type, ...identity };
    if (
      type === "opening" &&
      level.openings.some((opening) => opening.id === id)
    )
      return { kind: type, ...identity };
    if (type === "structural") {
      const item = level.structural.find((item) => item.id === id);
      if (item) return { kind: item.kind, ...identity };
    }
  }
  return null;
}

export default function ModelPreview({
  document,
  selection,
  onSelect,
}: {
  document: FloorplanDocument;
  selection: PlanSelection | null;
  onSelect: (selection: PlanSelection) => void;
}) {
  const scene = useMemo(() => {
    try {
      return buildSceneModel(document);
    } catch {
      return null;
    }
  }, [document]);
  if (!scene)
    return (
      <p className="notice error" role="alert">
        The saved geometry could not be rendered. Return to the 2D layout to
        review it.
      </p>
    );
  return (
    <Viewer3D
      scene={scene}
      selection={mapSelection(document, selection)}
      onPick={(pick) => onSelect(fromPick(pick))}
    />
  );
}
