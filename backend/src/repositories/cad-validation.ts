import type {
  FloorplanVersion,
  ValidationIssue,
  VersionValidation,
} from "@scan-design/shared";
import { detectRooms } from "@scan-design/shared/geometry";
import {
  cadCeilingIssues,
  cadOpeningClearanceIssues,
} from "@scan-design/shared/scene";

/** Validate the additional editable V3 features at the exact publication version. */
export function completeCadValidation(
  version: FloorplanVersion,
  validation: VersionValidation,
): VersionValidation {
  const draft = version.cadV3?.draft.level;
  if (!draft) return validation;

  const extra: ValidationIssue[] = [
    ...cadCeilingIssues(draft),
    ...cadOpeningClearanceIssues(draft),
  ];
  if (validation.report.passed) {
    const supported = new Set(
      detectRooms(version.document.levels[0]!, {cadStructures:draft.structural}).map(({ id }) => id),
    );
    if (!draft.rooms.length)
      extra.push({
        code: "OPEN_ROOM_LOOP",
        severity: "error",
        message: "The CAD draft needs a verified enclosed room.",
      });
    for (const room of draft.rooms) {
      if (!supported.has(room.id))
        extra.push({
          code: "OPEN_ROOM_LOOP",
          severity: "error",
          message: "This room lacks an enclosed editable wall boundary.",
          ref: { type: "room", id: room.id },
          point: room.polygon[0]!,
        });
    }
  }
  const reported = new Set(
    validation.report.issues
      .filter(({ code }) => code === "STRUCTURAL_UNRESOLVED")
      .map(({ ref }) => ref?.id),
  );
  for (const { id, status } of draft.structural) {
    if (status === "suggested" && !reported.has(id))
      extra.push({
        code: "STRUCTURAL_UNRESOLVED",
        severity: "error",
        message: "Confirm or dismiss the structural suggestion.",
        ref: { type: "structural", id },
      });
  }
  return extra.length
    ? {
        ...validation,
        report: {
          passed: false,
          issues: [...validation.report.issues, ...extra],
        },
      }
    : validation;
}
