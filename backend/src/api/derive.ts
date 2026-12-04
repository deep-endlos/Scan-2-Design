import { isDeepStrictEqual } from "node:util";
import type {
  DetectRooms,
  FloorplanDocument,
  SuggestStructural,
} from "@scan-design/shared";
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

      const derivedRooms = detectRooms({ ...level, rooms: [] });
      const signatures = (ids: string[]) => JSON.stringify([...ids].sort());
      const previousRooms = new Map(
        previousLevel?.rooms.map((room) => [
          signatures(room.boundaryWallIds),
          room,
        ]),
      );
      const edits = new Map(level.rooms.map((room) => [room.id, room]));
      const rooms = derivedRooms.map((room) => {
        const existing = previousRooms.get(signatures(room.boundaryWallIds));
        const edit = edits.get(existing?.id ?? room.id);
        return {
          ...room,
          id: existing?.id ?? room.id,
          type: edit ? edit.type : (existing?.type ?? null),
          label: edit?.label ?? existing?.label ?? room.label,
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
          structure.set(id, {
            ...(derived ?? element),
            status,
            geometry: edit?.geometry ?? derived?.geometry ?? element.geometry,
            elevation:
              edit?.elevation ?? derived?.elevation ?? element.elevation,
          });
        }
      }
      return { ...level, rooms, structural: [...structure.values()] };
    }),
  });
}

// Agent 0 owns the package export. API operations requiring detection fail closed
// until the geometry package is available at integration.
export async function loadFloorplanDeriver(): Promise<DeriveFloorplan> {
  const moduleName = "@scan-design/shared/geometry";
  try {
    const geometry = (await import(moduleName)) as {
      detectRooms?: DetectRooms;
      suggestStructural?: SuggestStructural;
    };
    if (geometry.detectRooms && geometry.suggestStructural)
      return createFloorplanDeriver(
        geometry.detectRooms,
        geometry.suggestStructural,
      );
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (
      failure.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED" &&
      failure.code !== "ERR_MODULE_NOT_FOUND"
    )
      throw error;
  }
  return () => {
    throw new ApiError(
      501,
      "NOT_IMPLEMENTED",
      "The shared geometry implementation is unavailable.",
    );
  };
}
