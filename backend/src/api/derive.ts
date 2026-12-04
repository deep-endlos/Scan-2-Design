import { isDeepStrictEqual } from "node:util";
import type {
  DetectRooms,
  FloorplanDocument,
  SuggestStructural,
} from "@scan-design/shared";
import {
  detectRooms as detectCanonicalRooms,
  structuralElevation,
  suggestStructural as suggestCanonicalStructure,
} from "@scan-design/shared/geometry";
import { ApiError } from "./errors.js";

export type DeriveFloorplan = (
  proposed: FloorplanDocument,
  previous: FloorplanDocument,
) => FloorplanDocument;

export function createFloorplanDeriver(
  detectRooms: DetectRooms,
  suggestStructural: SuggestStructural,
): DeriveFloorplan {
  return (proposed, previous) => ({
    ...proposed,
    levels: proposed.levels.map((level) => {
      const previousLevel = previous.levels.find(
        (candidate) => candidate.id === level.id,
      );
      if (!isDeepStrictEqual(level.underlay, previousLevel?.underlay))
        throw new ApiError(
          422,
          "INVALID_REQUEST",
          "Underlay calibration can only be set on the source scale endpoint.",
        );

      const derivedRooms = detectRooms({
        ...level,
        rooms: previousLevel?.rooms ?? [],
      });
      const edits = new Map(level.rooms.map((room) => [room.id, room]));
      const rooms = derivedRooms.map((room) => {
        const edit = edits.get(room.id);
        return {
          ...room,
          type: edit ? edit.type : room.type,
          label: edit?.label ?? room.label,
        };
      });

      const priorStructure = new Map(
        previousLevel?.structural.map((element) => [element.id, element]),
      );
      const structureEdits = new Map(
        level.structural.map((element) => [element.id, element]),
      );
      const structure = new Map(
        suggestStructural({ ...level, rooms, structural: [] }, []).map(
          (element) => [element.id, element],
        ),
      );
      for (const [id, element] of priorStructure) {
        const edit = structureEdits.get(id);
        const derived = structure.get(id);
        const status = edit?.status ?? element.status;
        if (
          derived ||
          status !== "suggested" ||
          element.detectedBy !== "heuristic" ||
          element.reason
        ) {
          const geometry =
            edit?.geometry ?? derived?.geometry ?? element.geometry;
          const elevation =
            edit?.elevation ?? derived?.elevation ?? element.elevation;
          structure.set(id, {
            ...(derived ?? element),
            status,
            geometry,
            elevation: structuralElevation({
              kind: element.kind,
              geometry,
              elevation,
            }),
          });
        }
      }
      return { ...level, rooms, structural: [...structure.values()] };
    }),
  });
}

export function loadFloorplanDeriver(): DeriveFloorplan {
  return createFloorplanDeriver(
    detectCanonicalRooms,
    suggestCanonicalStructure,
  );
}
