import { createHash } from "node:crypto";
import type { CadExtractionOverrides } from "@scan-design/shared";

/**
 * Identity of the CAD V3 producer this worker accepts for new extractions.
 * v3.5 keeps unflagged and touching hatch footprints, restores room labels as plan-view
 * evidence and accepts optional plan-detector hints (recorded in the trace as `vision`).
 */
export const CAD_V3_ENGINE_VERSION = "0.1.0-v3.5";

/**
 * Earlier producer identities whose stored drafts and traces remain readable.
 * Stored records keep their own engineVersion and configSha256; they are never
 * rewritten or re-validated against the current identity.
 */
export const CAD_V3_HISTORICAL_ENGINE_VERSIONS = [
  "0.1.0-v3.2",
  "0.1.0-v3.3",
  "0.1.0-v3.4",
] as const;

/** Matches publication_v3.config_sha256, independently of JSON key order. */
export function cadV3ConfigSha256(overrides: CadExtractionOverrides) {
  const { regionWcs, layerRoles } = overrides;
  const coordinate = (value: number) => {
    const encoded = Buffer.alloc(8);
    encoded.writeDoubleBE(value === 0 ? 0 : value);
    return encoded.toString("hex");
  };
  const bounds = regionWcs
    ? [regionWcs.min.x, regionWcs.min.y, regionWcs.max.x, regionWcs.max.y]
        .map(coordinate)
        .join(",")
    : "";
  const roles = Object.entries(layerRoles ?? {})
    .map(([name, role]) => [Buffer.from(name).toString("hex"), role] as const)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const lines = [
    "scan-design/cad-v3-config/1",
    `engine=${CAD_V3_ENGINE_VERSION}`,
    "budget=2000000",
    "nominalWallMm=150",
    "wallPolicy=measured_with_authored_centerlines",
    `unit=${overrides.unit ?? ""}`,
    `wallMode=${overrides.wallMode ?? ""}`,
    `region=${bounds}`,
    `layerRolesPresent=${layerRoles ? 1 : 0}`,
    ...(overrides.manualLayerReview ? ["manualLayerReview=1"] : []),
    ...roles.map(([name, role]) => `layer=${name}:${role}`),
  ];
  return createHash("sha256")
    .update(lines.join("\n") + "\n")
    .digest("hex");
}
