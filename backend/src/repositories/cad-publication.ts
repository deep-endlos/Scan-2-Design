import { isDeepStrictEqual } from "node:util";
import { mongo } from "mongoose";
import {
  CAD_ENGINE_RESPONSE_MAX_BYTES,
  cadEditableDraftSchema,
  cadStoredEvidenceSchema,
  cadV3ExtractReviewSchema,
  cadV3ExtractSuccessSchema,
  projectCadDraft,
} from "@scan-design/shared";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import type {
  CadEditableDraft,
  CadPublishedDraft,
  CadVerticalEvidence,
  FloorplanVersion,
  JobAttempt,
  SaveCadDraftInput,
  SourceRecord,
  WorkerResult,
} from "@scan-design/shared";
import { detectRooms } from "@scan-design/shared/geometry";
import { ApiError } from "../api/errors.js";

type WorkerPublication = Extract<
  WorkerResult,
  { publication: unknown }
>["publication"];

export function validateCadPublication(
  attempt: JobAttempt,
  input: WorkerPublication,
  source: SourceRecord | null,
) {
  const { payload } = attempt;
  if (payload.kind !== "cad-process") throw invalidPublication();
  if (Buffer.byteLength(JSON.stringify(input)) > CAD_ENGINE_RESPONSE_MAX_BYTES)
    throw invalidPublication();
  const parsed =
    input.status === "ok"
      ? cadV3ExtractSuccessSchema.safeParse(input)
      : cadV3ExtractReviewSchema.safeParse(input);
  if (!parsed.success) throw invalidPublication();
  const output = parsed.data;
  const { context } = output;
  const { overrides, sourceSha256 } =
    output.status === "ok" ? output.trace : output.reviewEvidence;
  if (
    context.projectId !== payload.projectId ||
    context.sourceId !== payload.sourceId ||
    context.jobId !== payload.jobId ||
    context.attempt !== attempt.attempt ||
    context.baseVersion !== payload.baseVersion ||
    source?.summary.projectId !== payload.projectId ||
    source.summary.id !== payload.sourceId ||
    source.summary.kind !== "dxf" ||
    source.verified?.sha256 !== sourceSha256 ||
    !isDeepStrictEqual(source.verified.cadArtifact, context.artifact) ||
    !isDeepStrictEqual(payload.overrides ?? {}, overrides)
  ) {
    throw new ApiError(
      422,
      "CAD_V3_LINEAGE_MISMATCH",
      "CAD evidence does not match the verified source and job claim.",
    );
  }
  return output;
}

function invalidPublication() {
  return new ApiError(
    422,
    "CAD_V3_INVALID_PUBLICATION",
    "The CAD V3 extraction result failed publication checks.",
  );
}

export function buildCadEvidence(
  cad: CadPublishedDraft,
  output: Extract<WorkerPublication, { status: "ok" }>,
) {
  const evidence = cadStoredEvidenceSchema.parse({
    ref: cad.traceRef,
    artifact: output.context.artifact,
    engineVersion: output.engineVersion,
    diagnostics: output.diagnostics,
    trace: output.trace,
  });
  // Leave room for database metadata under MongoDB's 16 MiB BSON limit.
  if (mongo.BSON.calculateObjectSize(evidence) > 12 * 1024 * 1024)
    throw invalidPublication();
  return evidence;
}

function invalidDraft() {
  return new ApiError(
    422,
    "CAD_V3_INVALID_DRAFT",
    "The CAD V3 edit failed draft or evidence checks.",
  );
}

function validVerticalEdit(
  vertical: CadVerticalEvidence,
  previous: CadVerticalEvidence | undefined,
  unchangedGeometry: boolean,
) {
  if (vertical.status === "measured")
    return unchangedGeometry && isDeepStrictEqual(vertical, previous);
  if (
    vertical.status === "user_confirmed" &&
    previous?.status === "user_confirmed" &&
    vertical.confirmationId === previous.confirmationId
  )
    return unchangedGeometry && isDeepStrictEqual(vertical, previous);
  return (
    !vertical.sourceRefs.length ||
    (unchangedGeometry &&
      isDeepStrictEqual(vertical.sourceRefs, previous?.sourceRefs))
  );
}

export function prepareCadDraftEdit(
  current: CadPublishedDraft,
  input: SaveCadDraftInput["draft"],
): CadEditableDraft {
  const parsed = cadEditableDraftSchema.safeParse(input);
  if (!parsed.success) throw invalidDraft();
  const draft = parsed.data;
  const previous = current.draft.level;
  const level = draft.level;
  if (level.id !== previous.id) throw invalidDraft();

  const previousOpenings = new Map(
    previous.openings.map((opening) => [opening.id, opening]),
  );
  const previousStructures = new Map(
    previous.structural.map((structure) => [structure.id, structure]),
  );
  const previousNodes = new Map(previous.nodes.map((node) => [node.id, node]));
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  const previousWalls = new Map(previous.walls.map((wall) => [wall.id, wall]));
  for (const { vertical, ...opening } of level.openings) {
    const old = previousOpenings.get(opening.id);
    const wall = walls.get(opening.wallId);
    const oldWall = previousWalls.get(opening.wallId);
    const unchanged =
      !!old &&
      old.kind === opening.kind &&
      old.wallId === opening.wallId &&
      old.offsetMm === opening.offsetMm &&
      old.widthMm === opening.widthMm &&
      !!wall &&
      !!oldWall &&
      isDeepStrictEqual(
        nodes.get(wall.startNodeId),
        previousNodes.get(oldWall.startNodeId),
      ) &&
      isDeepStrictEqual(
        nodes.get(wall.endNodeId),
        previousNodes.get(oldWall.endNodeId),
      );
    if (!validVerticalEdit(vertical, old?.vertical, unchanged))
      throw invalidDraft();
  }
  for (const structure of level.structural) {
    const old = previousStructures.get(structure.id);
    const unchanged =
      old?.kind === structure.kind &&
      isDeepStrictEqual(old.geometry, structure.geometry);
    if (
      !validVerticalEdit(structure.vertical, old?.vertical, unchanged) ||
      (structure.confidence !== undefined &&
        (!unchanged || structure.confidence !== old?.confidence))
    )
      throw invalidDraft();
  }
  const planar = projectCadDraft(draft).levels[0]!;
  const sameWalls =
    isDeepStrictEqual(level.nodes, previous.nodes) &&
    isDeepStrictEqual(level.walls, previous.walls);
  const edits = new Map(level.rooms.map((room) => [room.id, room]));
  const rooms = (
    sameWalls
      ? previous.rooms
      : detectRooms({ ...planar, rooms: previous.rooms })
  ).map((room) => {
    const edit = edits.get(room.id);
    return edit ? { ...room, type: edit.type, label: edit.label } : room;
  });
  const derived = cadEditableDraftSchema.safeParse({
    ...draft,
    level: { ...level, rooms },
  });
  if (!derived.success) throw invalidDraft();
  return derived.data;
}

export function assertCad3DDependencies(version: FloorplanVersion) {
  if (!version.cadV3) return;
  const dependencies = cadSceneDependencies(version.cadV3.draft);
  if (Object.values(dependencies).some((ids) => ids.length))
    throw new ApiError(
      409,
      "CAD_V3_3D_DEPENDENCIES",
      "Resolve the CAD draft's vertical or structural scene dependencies first.",
      dependencies,
    );
}
