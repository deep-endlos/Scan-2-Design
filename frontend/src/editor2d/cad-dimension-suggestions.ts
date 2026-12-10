import {
  CAD_V3_LEVEL_DATUM,
  DEFAULT_CEILING_HEIGHT_MM,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "@scan-design/shared";

type Level = CadEditableDraft["level"];
type Feature = Level["openings"][number] | Level["structural"][number];
export type CadRange = { bottomMm: number; topMm: number };

export const cadDesignDefaults = {
  doorHeightMm: 2100,
  windowSillMm: 900,
  windowHeightMm: 1200,
  beamDepthMm: 300,
};

export function suggestedRange(
  feature: Feature,
  ceilingHeightMm: number | null,
): CadRange | undefined {
  if (feature.vertical.status !== "unknown") return;
  const ceiling = ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM;
  const defaults = cadDesignDefaults;
  if (feature.kind === "window")
    return {
      bottomMm: defaults.windowSillMm,
      topMm: defaults.windowSillMm + defaults.windowHeightMm,
    };
  if (feature.kind === "column") return { bottomMm: 0, topMm: ceiling };
  if (feature.kind === "beam")
    return ceiling > defaults.beamDepthMm
      ? { bottomMm: ceiling - defaults.beamDepthMm, topMm: ceiling }
      : undefined;
  return { bottomMm: 0, topMm: defaults.doorHeightMm };
}

export function acceptRange(
  range: CadRange,
  sourceRefs: CadVerticalEvidence["sourceRefs"],
): CadVerticalEvidence {
  return {
    status: "user_confirmed",
    datum: CAD_V3_LEVEL_DATUM,
    confirmationId: crypto.randomUUID(),
    sourceRefs,
    ...range,
  };
}
