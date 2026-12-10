import { DEFAULT_CEILING_HEIGHT_MM } from "./source.js";

/**
 * Versioned design defaults for vertical dimensions that a 2D drawing cannot
 * provide. A user can accept them as assumptions ("assumed" vertical
 * evidence), which records the policy ID so the value stays identifiable as a
 * default rather than a measurement or a typed value.
 *
 * The values are pending product-owner confirmation (docs/sd/ASSUMPTIONS.md).
 * Never change the values of a published policy: add a new policy ID instead,
 * because the server checks saved assumptions against their named policy.
 */
export interface CadDesignDefaultsPolicy {
  id: string;
  ceilingHeightMm: number;
  doorHeightMm: number;
  windowSillMm: number;
  windowHeightMm: number;
  beamDepthMm: number;
}

export const CAD_RESIDENTIAL_DEFAULTS_V1 = Object.freeze({
  id: "residential_defaults_v1",
  ceilingHeightMm: DEFAULT_CEILING_HEIGHT_MM,
  doorHeightMm: 2100,
  windowSillMm: 900,
  windowHeightMm: 1200,
  beamDepthMm: 300,
} satisfies CadDesignDefaultsPolicy);

/** The policy that new suggestions use. */
export const CAD_DESIGN_DEFAULTS: CadDesignDefaultsPolicy =
  CAD_RESIDENTIAL_DEFAULTS_V1;

const policies = new Map<string, CadDesignDefaultsPolicy>([
  [CAD_RESIDENTIAL_DEFAULTS_V1.id, CAD_RESIDENTIAL_DEFAULTS_V1],
]);

export function cadDesignDefaultsPolicy(
  id: string,
): CadDesignDefaultsPolicy | undefined {
  return policies.get(id);
}

export type CadDefaultFeatureKind =
  "door" | "window" | "arch" | "opening" | "column" | "beam";
export type CadRange = { bottomMm: number; topMm: number };

/**
 * The default vertical range for a feature, relative to the level floor.
 * Doors, arches and plain openings share the door height. Columns run from
 * the floor to the ceiling. Beams hang the beam depth below the ceiling, so
 * no beam range exists when the ceiling is not above the beam depth. A null
 * ceiling uses the policy's suggested ceiling height. No default is offered
 * when it would reach above the ceiling, for example a 2100 mm door under a
 * 2000 mm ceiling: the user must enter that value.
 */
export function suggestedRange(
  kind: CadDefaultFeatureKind,
  ceilingHeightMm: number | null,
  policy: CadDesignDefaultsPolicy = CAD_DESIGN_DEFAULTS,
): CadRange | undefined {
  const ceiling = ceilingHeightMm ?? policy.ceilingHeightMm;
  const range = policyRange(kind, ceiling, policy);
  return range && range.topMm <= ceiling ? range : undefined;
}

/** Whether a feature kind's default is derived from the ceiling height. */
export function isCeilingDependentDefault(kind: CadDefaultFeatureKind) {
  return kind === "column" || kind === "beam";
}

function policyRange(
  kind: CadDefaultFeatureKind,
  ceiling: number,
  policy: CadDesignDefaultsPolicy,
): CadRange | undefined {
  switch (kind) {
    case "window":
      return {
        bottomMm: policy.windowSillMm,
        topMm: policy.windowSillMm + policy.windowHeightMm,
      };
    case "column":
      return ceiling > 0 ? { bottomMm: 0, topMm: ceiling } : undefined;
    case "beam":
      return ceiling > policy.beamDepthMm
        ? { bottomMm: ceiling - policy.beamDepthMm, topMm: ceiling }
        : undefined;
    case "door":
    case "arch":
    case "opening":
      return { bottomMm: 0, topMm: policy.doorHeightMm };
  }
}
