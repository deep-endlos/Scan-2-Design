import {
  CAD_DESIGN_DEFAULTS as policy,
  CAD_V3_LEVEL_DATUM,
  cadEditableDraftSchema,
  projectCadDraft,
  suggestedRange,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "@scan-design/shared";
import { validateFloorplan } from "@scan-design/shared/geometry";
import {
  cadCeilingIssues,
  cadOpeningClearanceIssues,
  cadSceneDependencies,
} from "@scan-design/shared/scene";

export function roomsWithoutAccess(level: CadEditableDraft["level"]) {
  const hosts = new Set(
    level.openings
      .filter((opening) => opening.kind !== "window" && !opening.niche)
      .map((opening) => opening.wallId),
  );
  return level.rooms.filter(
    (room) => !room.boundaryWallIds.some((id) => hosts.has(id)),
  );
}

export function previewDimensions(draft: CadEditableDraft) {
  return {
    ceilingHeightMm: draft.level.ceilingHeightMm ?? policy.ceilingHeightMm,
    doorHeightMm: policy.doorHeightMm,
    windowHeightMm: policy.windowHeightMm,
    windowSillMm: policy.windowSillMm,
  };
}

export type PreviewDimensions = ReturnType<typeof previewDimensions>;

/** A transient projection. Only explicit Save supplies a real confirmation ID. */
export function prepareCadPreview(
  draft: CadEditableDraft,
  values: PreviewDimensions,
  confirmationId = "preview_only",
  sketch = false,
  editing = false,
) {
  const { ceilingHeightMm, doorHeightMm, windowHeightMm, windowSillMm } =
    values;
  const level = draft.level;
  type Feature =
    (typeof level.openings)[number] | (typeof level.structural)[number];
  function project<T extends Feature>(item: T): T {
    if ("status" in item && item.status === "dismissed") return item;
    const { kind, vertical } = item;
    if (vertical.status !== "unknown" && vertical.status !== "assumed")
      return item;
    const defaults = suggestedRange(
      kind,
      kind === "door" || kind === "window" ? null : ceilingHeightMm,
    );
    if (!defaults) return item;
    const range =
      kind === "door"
        ? { bottomMm: 0, topMm: doorHeightMm }
        : kind === "window"
          ? { bottomMm: windowSillMm, topMm: windowSillMm + windowHeightMm }
          : defaults;
    const common = {
      ...range,
      datum: CAD_V3_LEVEL_DATUM,
      confirmationId,
      sourceRefs: vertical.sourceRefs,
    };
    const next: CadVerticalEvidence =
      range.bottomMm === defaults.bottomMm && range.topMm === defaults.topMm
        ? { ...common, status: "assumed", policyId: policy.id }
        : { ...common, status: "user_confirmed" };
    if (
      vertical.status === "assumed" &&
      next.status === "assumed" &&
      vertical.bottomMm === next.bottomMm &&
      vertical.topMm === next.topMm &&
      vertical.policyId === next.policyId
    )
      return item;
    return { ...item, vertical: next };
  }
  const projected = {
    ...draft,
    level: {
      ...level,
      ceilingHeightMm,
      openings: level.openings.map(project),
      structural: level.structural.map(project),
    },
  };
  const blocked = (message: string) => ({ ok: false as const, message });
  if (!editing && !level.rooms.length && !(sketch && level.walls.length))
    return blocked(
      "No closed room was found. Check the plan boundary and wall gaps in 2D.",
    );
  if (windowSillMm < 0 || !cadEditableDraftSchema.safeParse(projected).success)
    return blocked(
      "Check the dimensions. Heights must be positive and sills cannot be negative.",
    );
  if (Object.values(cadSceneDependencies(projected)).some((ids) => ids.length))
    return blocked(
      "An opening or structural element needs individual dimensions. Review it in 2D.",
    );
  const document = projectCadDraft(projected);
  const review = validateFloorplan(document, {
    stage: "review",
    cadStructures: projected.level.structural,
    requireRoomAgreement: true,
  });
  const issues = [
    ...review.issues,
    ...cadCeilingIssues(projected.level),
    ...cadOpeningClearanceIssues(projected.level),
  ];
  const errors = issues.filter(
    (i) => i.severity === "error" && !(sketch && i.code === "OPEN_ROOM_LOOP"),
  );
  if (!editing && errors.length) return blocked(errors[0]!.message);
  const changed =
    level.ceilingHeightMm !== ceilingHeightMm ||
    level.openings.some((o, i) => o !== projected.level.openings[i]) ||
    level.structural.some((s, i) => s !== projected.level.structural[i]);
  return { ok: true as const, draft: projected, document, changed, issues };
}
