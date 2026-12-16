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
  cadV2?: boolean,
) => FloorplanDocument;

export function createFloorplanDeriver(
  detectRooms: DetectRooms,
  suggestStructural: SuggestStructural,
): DeriveFloorplan {
  return (proposed, previous, cadV2) => ({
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

      const geometryUnchanged =
        previousLevel &&
        isDeepStrictEqual(level.nodes, previousLevel.nodes) &&
        isDeepStrictEqual(level.walls, previousLevel.walls);
      const derivedRooms =
        cadV2 && geometryUnchanged
          ? previousLevel.rooms
          : detectRooms({ ...level, rooms: previousLevel?.rooms ?? [] });
      const edits = new Map(level.rooms.map((room) => [room.id, room]));
      const rooms = derivedRooms.map(({ labelPoint, ...room }) => {
        const edit = edits.get(room.id);
        // The client owns where a room's name sits; removing it resets it.
        const point = edit ? edit.labelPoint : labelPoint;
        return {
          ...room,
          type: edit ? edit.type : room.type,
          label: edit?.label ?? room.label,
          ...(point ? { labelPoint: point } : {}),
        };
      });

      const priorStructure = new Map(
        previousLevel?.structural.map((element) => [element.id, element]),
      );
      const structureEdits = new Map(
        level.structural.map((element) => [element.id, element]),
      );
      const structure = new Map(
        (cadV2
          ? []
          : suggestStructural({ ...level, rooms, structural: [] }, [])
        ).map((element) => [element.id, element]),
      );
      for (const [id, element] of priorStructure) {
        const edit = structureEdits.get(id);
        if (!edit && element.detectedBy === "user") continue;
        const derived = structure.get(id);
        const changedFootprint =
          edit && !isDeepStrictEqual(edit.geometry, element.geometry);
        const status =
          cadV2 && changedFootprint
            ? "suggested"
            : (edit?.status ?? element.status);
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
      for (const [id, element] of structureEdits) {
        if (
          !priorStructure.has(id) &&
          !structure.has(id) &&
          element.detectedBy === "user"
        ) {
          structure.set(id, {
            ...element,
            elevation: structuralElevation(element),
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
