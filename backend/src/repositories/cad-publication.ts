import { isDeepStrictEqual } from "node:util";
import { mongo } from "mongoose";
import {
  CAD_ENGINE_RESPONSE_MAX_BYTES,
  cadEditableDraftSchema,
  cadStoredEvidenceSchema,
  cadV3ExtractReviewSchema,
  cadV3ExtractSuccessSchema,
  matchesCadDesignDefault,
  projectCadDraft,
} from "@scan-design/shared";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import type {
  CadAssumedVertical,
  CadEditableDraft,
  CadPublishedDraft,
  CadVerticalEvidence,
  FloorplanVersion,
  JobAttempt,
  SaveCadDraftInput,
  SourceRecord,
  WorkerResult,
} from "@scan-design/shared";
import { columnJunctions, detectRooms } from "@scan-design/shared/geometry";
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
    source.summary.kind !== context.artifact.sourceKind ||
    !source.verified ||
    (context.artifact.conversion
      ? source.verified.sha256 !== context.artifact.conversion.originalSha256 ||
        !source.verified.derivativeKey
      : source.verified.sha256 !== sourceSha256) ||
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

/** Eligibility for automatic preview only. Final validation still runs on the saved version. */
export function cadImportChecks({
  draft,
  trace,
}: Pick<Extract<WorkerPublication, { status: "ok" }>, "draft" | "trace">) {
  const { walls, nodes, rooms } = draft.level;
  const points = new Map(nodes.map((node) => [node.id, node]));
  const codes = new Set(trace.unresolved.map((item) => item.code));
  const checks: NonNullable<CadPublishedDraft["importChecks"]> = [];
  if (trace.selected.unitEvidence === "geometry") checks.push("scale");
  if (trace.selected.wallMode !== "double_line") checks.push("faces");
  if (walls.some((w) => w.thicknessMm < 75 || w.thicknessMm > 400))
    checks.push("thickness");
  if (
    walls.some((w) => {
      const a = points.get(w.startNodeId),
        b = points.get(w.endNodeId);
      return !a || !b || Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 6;
    })
  )
    checks.push("alignment");
  if (
    !rooms.length ||
    codes.has("INCOMPLETE_TOPOLOGY") ||
    codes.has("UNEXPLAINED_WALL_GAP")
  )
    checks.push("closure");
  if (
    ["REVIEW_PARTIAL_PLAN", "REVIEW_ROOM_LABEL", "REVIEW_ROOM_SIZE"].some(
      (code) => codes.has(code),
    )
  )
    checks.push("rooms");
  if (
    codes.has("REVIEW_OPENING_TAG") ||
    trace.openingAssociations.some(
      (o) => o.state === "unresolved" || o.state === "unsupported",
    )
  )
    checks.push("openings");
  if (
    codes.has("REVIEW_INFERRED_WALL") ||
    trace.elements.some(
      (e) => e.kind === "wall" && e.thicknessBasis === "nominal",
    )
  )
    checks.push("inferred");
  return checks;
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

export function parseCadDraftForSave(input: unknown, derived = false) {
  const parsed = cadEditableDraftSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const category = derived
    ? "derived_geometry"
    : parsed.error.issues.some(
          (issue) =>
            issue.code === "custom" && issue.params?.rule === "references",
        )
      ? "references"
      : "schema";
  const issues = parsed.error.issues
    .slice(0, 12)
    .map(({ code, path, message }) => ({
      path: path.map(String),
      rule: code,
      message: code === "custom" ? message : "Check the value in this field.",
    }));
  throw new ApiError(
    422,
    "CAD_V3_INVALID_DRAFT",
    `${
      category === "derived_geometry"
        ? "The edited walls could not produce a valid room boundary."
        : category === "references"
          ? "Check the wall or opening references in the edited plan."
          : "Check the edited plan for invalid fields."
    } ${issues[0]?.path.join(".") ?? ""}`.trim(),
    { category, issues },
  );
}

function protectedEvidence(featureId: string, field: string) {
  return new ApiError(
    422,
    "CAD_V3_INVALID_DRAFT",
    "This edit conflicts with saved CAD evidence. Use the editor to adjust the feature or confirm its dimensions.",
    { category: "protected_evidence", featureId, field },
  );
}

function validVerticalEdit(
  vertical: CadVerticalEvidence,
  previous: CadVerticalEvidence | undefined,
  unchangedGeometry: boolean,
  original: CadVerticalEvidence | undefined,
  isPolicyDefault: (assumed: CadAssumedVertical) => boolean,
) {
  if (vertical.status === "measured")
    return (
      (unchangedGeometry && isDeepStrictEqual(vertical, previous)) ||
      isDeepStrictEqual(vertical, original)
    );
  // A saved confirmation or accepted default carries forward only unchanged.
  if (
    (vertical.status === "user_confirmed" || vertical.status === "assumed") &&
    previous?.status === vertical.status &&
    vertical.confirmationId === previous.confirmationId
  )
    return unchangedGeometry && isDeepStrictEqual(vertical, previous);
  // A newly accepted default must be exactly its named policy's value for the
  // feature kind and current ceiling, and never replaces measured evidence.
  if (
    vertical.status === "assumed" &&
    (!isPolicyDefault(vertical) ||
      (unchangedGeometry && previous?.status === "measured"))
  )
    return false;
  return (
    !vertical.sourceRefs.length ||
    (unchangedGeometry &&
      isDeepStrictEqual(vertical.sourceRefs, previous?.sourceRefs)) ||
    isDeepStrictEqual(vertical.sourceRefs, original?.sourceRefs)
  );
}

export function prepareCadDraftEdit(
  current: CadPublishedDraft,
  input: SaveCadDraftInput["draft"],
  origin: CadEditableDraft = current.draft,
): CadEditableDraft {
  const draft = parseCadDraftForSave(input);
  const previous = current.draft.level;
  const level = draft.level;
  if (level.id !== previous.id)
    throw protectedEvidence(previous.id, "level.id");

  const previousOpenings = indexOpenings(previous);
  const originalOpenings = indexOpenings(origin.level);
  const ceiling = level.ceilingHeightMm;
  for (const [id, feature] of indexOpenings(level)) {
    const old = previousOpenings.get(id);
    const authored = originalOpenings.get(id);
    if (
      !validVerticalEdit(
        feature.vertical,
        old?.vertical,
        isDeepStrictEqual(feature.geometry, old?.geometry),
        isDeepStrictEqual(feature.geometry, authored?.geometry)
          ? authored?.vertical
          : undefined,
        (assumed) =>
          matchesCadDesignDefault(feature.geometry.kind, assumed, ceiling),
      )
    )
      throw protectedEvidence(id, "opening.vertical");
  }
  const previousStructures = new Map(
    previous.structural.map((structure) => [structure.id, structure]),
  );
  const originalStructures = new Map(
    origin.level.structural.map((structure) => [structure.id, structure]),
  );
  for (const structure of level.structural) {
    const old = previousStructures.get(structure.id);
    const unchanged =
      old?.kind === structure.kind &&
      isDeepStrictEqual(old.geometry, structure.geometry);
    const original = originalStructures.get(structure.id);
    const authored =
      original?.kind === structure.kind &&
      isDeepStrictEqual(original.geometry, structure.geometry)
        ? original
        : undefined;
    if (
      !validVerticalEdit(
        structure.vertical,
        old?.vertical,
        unchanged,
        authored?.vertical,
        (assumed) => matchesCadDesignDefault(structure.kind, assumed, ceiling),
      )
    )
      throw protectedEvidence(structure.id, "structural.vertical");
    if (
      structure.confidence !== undefined &&
      !(unchanged && structure.confidence === old?.confidence) &&
      structure.confidence !== authored?.confidence
    )
      throw protectedEvidence(structure.id, "structural.confidence");
  }
  const planar = projectCadDraft(draft).levels[0]!;
  const options = { cadStructures: level.structural };
  const sameWalls =
    !columnJunctions(planar, options).joins.length &&
    isDeepStrictEqual(level.structural, previous.structural) &&
    isDeepStrictEqual(level.nodes, previous.nodes) &&
    isDeepStrictEqual(level.walls, previous.walls);
  const edits = new Map(level.rooms.map((room) => [room.id, room]));
  const rooms = (
    sameWalls
      ? previous.rooms
      : detectRooms({ ...planar, rooms: previous.rooms }, options)
  ).map(({ labelPoint, ...room }) => {
    const edit = edits.get(room.id);
    const point = edit ? edit.labelPoint : labelPoint;
    // The shared geometry engine omits optional holes on a simple polygon.
    // The V3 draft uses an explicit empty ring list.
    return {
      ...room,
      holes: room.holes ?? [],
      ...(edit ? { type: edit.type, label: edit.label } : {}),
      ...(point ? { labelPoint: point } : {}),
    };
  });
  return parseCadDraftForSave(
    {
      ...draft,
      level: { ...level, rooms },
    },
    true,
  );
}

function indexOpenings(level: CadEditableDraft["level"]) {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  return new Map(
    level.openings.map(({ id, vertical, kind, wallId, offsetMm, widthMm }) => {
      const wall = walls.get(wallId)!;
      return [
        id,
        {
          vertical,
          geometry: {
            kind,
            wallId,
            offsetMm,
            widthMm,
            start: nodes.get(wall.startNodeId),
            end: nodes.get(wall.endNodeId),
          },
        },
      ];
    }),
  );
}

export function assertCad3DDependencies(version: FloorplanVersion) {
  if (!version.cadV3) return;
  const dependencies = cadSceneDependencies(version.cadV3.draft);
  if (Object.values(dependencies).some((ids) => ids.length))
    throw new ApiError(
      409,
      "CAD_V3_3D_DEPENDENCIES",
      "Accept or enter opening dimensions and review structural elevations before generating 3D.",
      dependencies,
    );
}
