import type { Job, JobKind, ProjectStatus } from "@scan-design/shared";

export const statusLabel: Record<ProjectStatus, string> = {
  draft: "Awaiting upload",
  source_uploaded: "Upload received",
  processing: "Processing",
  source_review: "Source review",
  layout_review: "Layout review",
  model_review: "Model review",
  validation_failed: "Needs corrections",
  ready_for_design: "Design ready",
};

export const jobLabel: Record<JobKind, string> = {
  "source-validate": "Checking the file",
  "dxf-inspect": "Inspecting DXF layers",
  "image-inspect": "Preparing the image",
  "pdf-rasterize": "Rendering the PDF page",
  "dxf-normalize": "Extracting the floor plan",
  "cad-process": "Checking CAD scale, walls and rooms",
  validate: "Validating the saved floor plan",
};

export const activeJob = (job?: Job) =>
  job?.status === "running" || job?.status === "queued";

export const steps = [
  ["upload", "Upload"],
  ["processing", "Processing"],
  ["source", "Source review"],
  ["layout", "2D layout"],
  ["model", "3D model"],
  ["validation", "Validation"],
  ["studio", "Design Studio"],
] as const;

type ProjectStep = (typeof steps)[number][0];

export function persistedStep(status: ProjectStatus): ProjectStep {
  switch (status) {
    case "draft":
      return "upload";
    case "source_uploaded":
    case "processing":
      return "processing";
    case "source_review":
      return "source";
    case "layout_review":
      return "layout";
    case "model_review":
      return "model";
    case "validation_failed":
      return "validation";
    case "ready_for_design":
      return "studio";
  }
}
