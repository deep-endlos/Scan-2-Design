import {
  CAD_DESIGN_DEFAULTS,
  CAD_V3_LEVEL_DATUM,
  needsCadReconfirmation,
  suggestedRange as policyRange,
  type CadEditableDraft,
  type CadRange,
  type CadVerticalEvidence,
} from "@scan-design/shared";

type Level = CadEditableDraft["level"];
type Feature = Level["openings"][number] | Level["structural"][number];
export type { CadRange };

/** The shared, versioned policy. The editor keeps no copy of its values. */
export const cadDesignDefaults = CAD_DESIGN_DEFAULTS;

/** The policy default for a feature whose source elevation is unknown. */
export function suggestedRange(
  feature: Feature,
  ceilingHeightMm: number | null,
): CadRange | undefined {
  if (feature.vertical.status !== "unknown") return;
  return policyRange(feature.kind, ceilingHeightMm);
}

/**
 * An accepted default that the current ceiling made stale, with the policy's
 * new value as a proposal. No proposal exists when no default fits under the
 * ceiling; the user then enters the value. Measured and entered values are
 * never proposals.
 */
export function reconfirmation(
  feature: Feature,
  ceilingHeightMm: number | null,
): { proposal: CadRange | undefined } | undefined {
  if (!needsCadReconfirmation(feature.kind, feature.vertical, ceilingHeightMm))
    return;
  return { proposal: policyRange(feature.kind, ceilingHeightMm) };
}

/**
 * The user accepted a suggested default. It stays an assumption: the server
 * checks it against the named policy and it is never shown as measured.
 */
export function assumeDefault(
  range: CadRange,
  sourceRefs: CadVerticalEvidence["sourceRefs"],
  confirmationId: string = crypto.randomUUID(),
): CadVerticalEvidence {
  return {
    status: "assumed",
    policyId: CAD_DESIGN_DEFAULTS.id,
    datum: CAD_V3_LEVEL_DATUM,
    ...range,
    confirmationId,
    sourceRefs,
  };
}

/** A value the user entered, whatever it equals. */
export function confirmRange(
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

/**
 * Record a range the user submitted for one feature. It is always the user's
 * value, even when it equals the policy default: only the bulk acceptance of
 * suggestions records an assumption.
 */
export function enteredRange(
  range: CadRange,
  sourceRefs: CadVerticalEvidence["sourceRefs"],
) {
  return confirmRange(range, sourceRefs);
}

export type VerticalOrigin =
  | "measured"
  | "assumed"
  | "assumed_stale"
  | "entered"
  | "other_datum"
  | "unknown";

export function verticalOrigin(
  feature: Feature,
  ceilingHeightMm: number | null,
): VerticalOrigin {
  const { vertical } = feature;
  if (vertical.status === "unknown") return "unknown";
  if (vertical.datum !== CAD_V3_LEVEL_DATUM) return "other_datum";
  if (vertical.status === "measured") return "measured";
  if (vertical.status !== "assumed") return "entered";
  return reconfirmation(feature, ceilingHeightMm) ? "assumed_stale" : "assumed";
}

export const verticalOriginLabel: Record<VerticalOrigin, string> = {
  measured: "Measured from drawing",
  assumed: "Suggested default",
  assumed_stale: "Suggested default, needs reconfirming",
  entered: "Entered by you",
  other_datum: "Measured from another datum",
  unknown: "Not in the drawing",
};
