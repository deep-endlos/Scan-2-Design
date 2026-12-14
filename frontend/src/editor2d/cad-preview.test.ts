import { expect, it } from "vitest";
import { cadEditableDraftSchema } from "@scan-design/shared";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import { detectRooms } from "@scan-design/shared/geometry";
import {
  prepareCadPreview,
  previewDimensions,
  roomsWithoutAccess,
} from "../flow/cad-preview";

function sourceDraft() {
  const level = floorplanFixtures["simple-1bhk"].levels[0]!;
  return cadEditableDraftSchema.parse({
    schemaVersion: 1,
    units: "mm",
    frame: "absolute_wcs_mm",
    level: {
      ...level,
      ceilingHeightMm: null,
      rooms: detectRooms(level).map((room) => ({
        ...room,
        holes: room.holes ?? [],
      })),
      openings: level.openings.map(
        ({ id, kind, wallId, widthMm, offsetMm }) => ({
          id,
          kind,
          wallId,
          widthMm,
          offsetMm,
          vertical: {
            status: "unknown",
            reason: "source_is_planar",
            sourceRefs: [],
          },
        }),
      ),
    },
  });
}

it("projects defaults without changing the planar source and preserves entered heights", () => {
  const source = sourceDraft();
  const values = previewDimensions(source);
  const preview = prepareCadPreview(source, values);
  if (!preview.ok) throw Error(preview.message);
  expect(preview.draft.level.ceilingHeightMm).toBe(2700);
  expect(source.level.ceilingHeightMm).toBeNull();
  expect(
    source.level.openings.every((o) => o.vertical.status === "unknown"),
  ).toBe(true);
  const saved = prepareCadPreview(
    source,
    { ...values, doorHeightMm: 2200 },
    "accept-1",
  );
  if (!saved.ok) throw Error(saved.message);
  expect(saved.draft.level.openings[0]?.vertical).toMatchObject({
    status: "user_confirmed",
    topMm: 2200,
    confirmationId: "accept-1",
  });
  expect(saved.draft.level.openings[1]?.vertical).toMatchObject({
    status: "assumed",
    bottomMm: 900,
    topMm: 2100,
    confirmationId: "accept-1",
  });
  const next = prepareCadPreview(saved.draft, {
    ...values,
    ceilingHeightMm: 2900,
    doorHeightMm: 2050,
  });
  if (!next.ok) throw Error(next.message);
  expect(next.draft.level.openings).toEqual(saved.draft.level.openings);
});

it("blocks missing rooms, negative sills and openings above the ceiling", () => {
  const source = sourceDraft();
  const values = previewDimensions(source);
  for (const options of [
    { windowSillMm: -1 },
    { doorHeightMm: 3000 },
    { ceilingHeightMm: 1800 },
  ]) {
    expect(prepareCadPreview(source, { ...values, ...options }).ok).toBe(false);
  }
  source.level.rooms = [];
  expect(prepareCadPreview(source, values).ok).toBe(false);
});

it("flags enclosed rooms without a door or passage even when a window exists", () => {
  const { level } = sourceDraft();
  const room = level.rooms[0]!;
  const opening = { ...level.openings[0]!, wallId: room.boundaryWallIds[0]! };
  for (const kind of ["door", "opening", "window"] as const) {
    const flagged = roomsWithoutAccess({
      ...level,
      rooms: [room],
      openings: [{ ...opening, kind }],
    });
    expect(flagged).toEqual(kind === "window" ? [room] : []);
  }
});
