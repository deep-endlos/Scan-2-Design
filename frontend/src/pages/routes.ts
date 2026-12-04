export const dashboardPath = "/scan-design";

export const projectPath = (id: string, studio = false) =>
  `${dashboardPath}/projects/${encodeURIComponent(id)}${studio ? "/design-studio" : ""}`;
