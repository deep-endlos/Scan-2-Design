import {
  CAD_DESIGN_DEFAULTS,
  CAD_V3_LEVEL_DATUM,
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

/** The policy default for a feature kind, whatever its current evidence. */
export function policyDefault(
  kind: Feature["kind"],
  ceilingHeightMm: number | null,
) {
  return policyRange(kind, ceilingHeightMm);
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

/** A value the user entered that differs from the suggested default. */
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

/** Record a range entered or kept in the editor with its honest origin. */
export function enteredRange(
  kind: Feature["kind"],
  range: CadRange,
  ceilingHeightMm: number | null,
  sourceRefs: CadVerticalEvidence["sourceRefs"],
) {
  const fallback = policyDefault(kind, ceilingHeightMm);
  return fallback &&
    fallback.bottomMm === range.bottomMm &&
    fallback.topMm === range.topMm
    ? assumeDefault(range, sourceRefs)
    : confirmRange(range, sourceRefs);
}

export type VerticalOrigin =
  | "measured"
  | "assumed"
  | "entered"
  | "other_datum"
  | "unknown";

export function verticalOrigin(vertical: CadVerticalEvidence): VerticalOrigin {
  if (vertical.status === "unknown") return "unknown";
  if (vertical.datum !== CAD_V3_LEVEL_DATUM) return "other_datum";
  if (vertical.status === "measured") return "measured";
  return vertical.status === "assumed" ? "assumed" : "entered";
}

export const verticalOriginLabel: Record<VerticalOrigin, string> = {
  measured: "Measured from drawing",
  assumed: "Suggested default",
  entered: "Entered by you",
  other_datum: "Measured from another datum",
  unknown: "Not in the drawing",
};
