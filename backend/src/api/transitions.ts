import { versionValidationSchema } from "@scan-design/shared";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import type {
  FloorplanVersion,
  Project,
  ProjectStatus,
  SourceValidation,
  VersionValidation,
} from "@scan-design/shared";

type Transition =
  | { event: "upload_verified"; validation: SourceValidation }
  | { event: "job_enqueued"; initial: boolean }
  | { event: "source_inspected" }
  | { event: "initial_floorplan" }
  | { event: "reject_cad_recognition" }
  | { event: "generate_model" }
  | { event: "final_failed" }
  | { event: "edit"; saved: FloorplanVersion }
  | { event: "design_ready" }
  | { event: "source_failed"; initial: boolean }
  | { event: "reset" };

export function canTransition(
  project: Project,
  floorplan: FloorplanVersion | null,
  report: VersionValidation | null,
  transition: Transition,
): ProjectStatus | null {
  const current =
    floorplan?.projectId === project.id &&
    floorplan.id === project.currentFloorplanVersionId &&
    floorplan.sourceId === project.currentSourceId
      ? floorplan
      : null;
  const reportMatches =
    !!current &&
    !!report &&
    report.floorplanVersionId === current.id &&
    report.version === current.version &&
    versionValidationSchema.safeParse(report).success;
  const cadLevel = current?.cadV3?.draft.level;
  const cadDependencies =
    current?.cadV3 &&
    Object.values(cadSceneDependencies(current.cadV3.draft)).some(
      (ids) => ids.length > 0,
    );

  switch (transition.event) {
    case "upload_verified":
      return project.status === "draft" &&
        transition.validation.ok &&
        !transition.validation.errors.length
        ? "source_uploaded"
        : null;
    case "job_enqueued":
      return project.status ===
        (transition.initial ? "source_uploaded" : "source_review")
        ? "processing"
        : null;
    case "source_inspected":
      return project.status === "processing" ? "source_review" : null;
    case "initial_floorplan":
      return (project.status === "processing" ||
        project.status === "source_review") &&
        current
        ? "layout_review"
        : null;
    case "reject_cad_recognition":
      return project.status === "layout_review" && current?.cadV3
        ? "processing"
        : null;
    case "generate_model":
      return project.status === "layout_review" &&
        reportMatches &&
        !cadDependencies &&
        (!current?.cad || current.cad.dimensionsConfirmed) &&
        report.stage === "review" &&
        report.report.passed &&
        (!cadLevel || cadLevel.rooms.length > 0) &&
        current.document.levels.every((level) => level.ceilingHeightMm !== null)
        ? "model_review"
        : null;
    case "final_failed":
      return project.status === "model_review" &&
        reportMatches &&
        !cadDependencies &&
        (!current?.cad || current.cad.dimensionsConfirmed) &&
        report.stage === "final" &&
        !report.report.passed
        ? "validation_failed"
        : null;
    case "edit": {
      const saved = transition.saved;
      if (
        !current ||
        saved.projectId !== project.id ||
        saved.sourceId !== current.sourceId ||
        saved.parentVersionId !== current.id ||
        saved.version <= current.version
      )
        return null;
      if (project.status === "layout_review") return "layout_review";
      return ["model_review", "validation_failed", "ready_for_design"].includes(
        project.status,
      )
        ? saved.cadV3
          ? "layout_review"
          : "model_review"
        : null;
    }
    case "design_ready":
      return project.status === "model_review" &&
        reportMatches &&
        !cadDependencies &&
        report.stage === "final" &&
        report.report.passed &&
        (!cadLevel ||
          (cadLevel.rooms.length > 0 &&
            cadLevel.structural.every(
              (item) => item.status !== "suggested",
            ))) &&
        current.document.levels.every(
          (level) =>
            level.ceilingHeightMm !== null &&
            level.rooms.every((room) => room.type !== null) &&
            level.structural.every((element) => element.status !== "suggested"),
        )
        ? "ready_for_design"
        : null;
    case "source_failed":
      return project.status === "processing"
        ? transition.initial
          ? "source_uploaded"
          : "source_review"
        : null;
    case "reset":
      return project.status !== "ready_for_design" ? "draft" : null;
  }
}
