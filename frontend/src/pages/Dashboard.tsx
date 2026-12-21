import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import {
  propertyTypeSchema,
  type ListProjectsResponse,
  type Project,
  type PropertyType,
} from "@scan-design/shared";
import { errorMessage, request, RequestError } from "../api/client";
import { nestlikeAuthConfigured, nestlikeLoginUrl } from "../api/nestlike";
import { projectPath } from "./routes";
import { statusLabel } from "../flow/status";
import { ProjectThumbnail } from "./ProjectThumbnail";
import { ScannerDialog } from "../flow/ScannerHandoff";

const labels: Record<PropertyType, string> = {
  apartment: "Apartment",
  villa: "Villa",
  bungalow: "Bungalow",
  office: "Office",
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<ListProjectsResponse>();
  const [listError, setListError] = useState<string>();
  const [form, setForm] = useState<Project | "new">();
  const [saving, setSaving] = useState(false);
  const [starter, setStarter] = useState<
    "rectangle" | "one-bedroom" | "upload"
  >("upload");
  const [drawShortcut, setDrawShortcut] = useState(false);
  const [authNeeded, setAuthNeeded] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [scanProject, setScanProject] = useState<Project>();

  useEffect(() => {
    const controller = new AbortController();
    void request("listProjects", {
      query: { page, pageSize: 12 },
      signal: controller.signal,
    })
      .then((projects) => {
        if (controller.signal.aborted) return;
        setResult(projects);
        setAuthNeeded(false);
        setScanProject((selected) =>
          selected &&
          projects.items.some((project) => project.id === selected.id)
            ? selected
            : undefined,
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setListError(errorMessage(error));
          if (
            error instanceof RequestError &&
            [401, 403].includes(error.status)
          ) {
            setAuthNeeded(true);
            setResult(undefined);
            setScanProject(undefined);
            setForm(undefined);
          }
        }
      });
    return () => controller.abort();
  }, [page, revision]);

  useEffect(() => {
    if (!authNeeded && !nestlikeAuthConfigured) return;
    const recheck = () => {
      if (!document.hidden) {
        setResult(undefined);
        setListError(undefined);
        setRevision((value) => value + 1);
      }
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [authNeeded]);

  function refresh() {
    setListError(undefined);
    setRevision((value) => value + 1);
  }

  function edit(project: Project | "new") {
    setFormError(undefined);
    setForm(project);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const name = String(values.get("name") ?? "").trim();
    if (!name) {
      setFormError("Enter a project name.");
      return;
    }
    const body = {
      name,
      propertyType: propertyTypeSchema.parse(values.get("propertyType")),
    };
    setSaving(true);
    setFormError(undefined);
    try {
      if (form && form !== "new") {
        const updated = await request("patchProject", {
          params: { id: form.id },
          body,
        });
        setResult(
          (current) =>
            current && {
              ...current,
              items: current.items.map((item) =>
                item.id === updated.id ? updated : item,
              ),
            },
        );
        setForm(undefined);
        refresh();
      } else {
        const created = await request("createProject", {
          body: starter === "upload" ? body : { ...body, starter },
        });
        onOpen(created.id);
      }
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  function follow(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onOpen(id);
  }

  return (
    <>
      <section className="dashboard-hero">
        <div>
          <p className="eyebrow">Scan To Design</p>
          <h1>Your projects</h1>
          <p>Draw, upload or scan your home to explore it in 3D.</p>
          <button
            type="button"
            className="primary"
            disabled={authNeeded}
            onClick={() => {
              setStarter("rectangle");
              setDrawShortcut(true);
              edit("new");
            }}
          >
            Draw floor plan
          </button>{" "}
          <button
            type="button"
            disabled={authNeeded}
            onClick={() => {
              setStarter("upload");
              setDrawShortcut(false);
              edit("new");
            }}
          >
            New project
          </button>
        </div>
        <div className="hero-drawing" aria-hidden="true">
          <div className="blueprint">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
      </section>
      {form && (
        <section
          className="panel project-form"
          aria-labelledby="project-form-title"
        >
          <h2 id="project-form-title">
            {form === "new" ? "Create a project" : "Edit project details"}
          </h2>
          {form === "new" && drawShortcut && (
            <div className="starter-options">
              {(["upload", "rectangle", "one-bedroom"] as const).map(
                (key, i) => (
                  <button
                    key={key}
                    aria-pressed={key === starter}
                    onClick={() => setStarter(key)}
                  >
                    <svg
                      width="60"
                      height="42"
                      viewBox="0 0 60 42"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path
                        d={
                          [
                            "M12 26v10h36V26M30 28V5m-9 10 9-10 9 10",
                            "M6 4H54V38H6Z",
                            "M6 4H54V38H6ZM32 4v12m0 6v16M32 24h22M6 17h10m8 0h8",
                          ][i]
                        }
                      />
                    </svg>
                    {
                      [
                        "Upload CAD or image",
                        "Rectangle · 8 × 6 m",
                        "1 BHK · 8 × 6 m",
                      ][i]
                    }
                  </button>
                ),
              )}
            </div>
          )}
          <form
            onSubmit={(event) => void submit(event)}
            key={form === "new" ? form : form.id}
          >
            <label>
              Project name
              <input
                autoFocus
                name="name"
                required
                maxLength={120}
                defaultValue={form === "new" ? "" : form.name}
              />
            </label>
            <label>
              Property type
              <select
                name="propertyType"
                defaultValue={form === "new" ? "apartment" : form.propertyType}
              >
                {propertyTypeSchema.options.map((value) => (
                  <option key={value} value={value}>
                    {labels[value]}
                  </option>
                ))}
              </select>
            </label>
            <div className="actions">
              <button type="submit" className="primary" disabled={saving}>
                {saving
                  ? "Saving…"
                  : form === "new"
                    ? "Create project"
                    : "Save project details"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => setForm(undefined)}
              >
                Cancel
              </button>
            </div>
          </form>
          {formError && (
            <p className="notice error" role="alert">
              {formError}
            </p>
          )}
        </section>
      )}
      <section aria-labelledby="project-list-title" className="project-list">
        <div className="section-heading">
          <h2 id="project-list-title">Project library</h2>
          {result && (
            <span>
              {result.total} {result.total === 1 ? "project" : "projects"}
            </span>
          )}
        </div>
        {!result && !listError && <p role="status">Loading projects…</p>}
        {listError && (
          <div className="notice error" role="alert">
            {listError}{" "}
            {authNeeded && nestlikeLoginUrl && (
              <a
                href={nestlikeLoginUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="button"
              >
                Sign in to NestLIKE
              </a>
            )}
            <button type="button" onClick={refresh}>
              Try again
            </button>
          </div>
        )}
        {result?.items.length === 0 && (
          <div className="panel empty">
            <h3>No projects yet</h3>
            <p>Choose Draw, Upload or Scan to create a layout.</p>
          </div>
        )}
        {!!result?.items.length && (
          <ul className="project-grid">
            {result.items.map((project) => (
              <li key={project.id} className="project-card">
                <div className="project-card-top">
                  <ProjectThumbnail project={project} />
                  <span
                    className={
                      project.status === "ready_for_design"
                        ? "badge good"
                        : "badge"
                    }
                  >
                    {statusLabel[project.status]}
                  </span>
                </div>
                <div className="project-card-body">
                  <div className="eyebrow">{labels[project.propertyType]}</div>
                  <h3>{project.name}</h3>
                  <p>
                    Updated{" "}
                    <time dateTime={project.updatedAt}>
                      {date.format(new Date(project.updatedAt))}
                    </time>
                  </p>
                  <div className="actions">
                    <a
                      className="button primary"
                      aria-label={`Open ${project.name}`}
                      href={projectPath(project.id)}
                      onClick={(event) => follow(event, project.id)}
                    >
                      Open project
                    </a>
                    {project.status !== "ready_for_design" && (
                      <button
                        type="button"
                        aria-label={`Edit details for ${project.name}`}
                        onClick={() => edit(project)}
                      >
                        Edit details
                      </button>
                    )}
                    {project.status !== "draft" && (
                      <button
                        type="button"
                        aria-label={`Scan house for ${project.name}`}
                        onClick={() => setScanProject(project)}
                      >
                        Scan house
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {result && result.total > result.pageSize && (
          <nav aria-label="Project pages" className="actions">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {result.page} of {Math.ceil(result.total / result.pageSize)}
            </span>
            <button
              type="button"
              disabled={page * result.pageSize >= result.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </nav>
        )}
      </section>
      {scanProject && (
        <ScannerDialog
          id={scanProject.id}
          replacing={
            !!scanProject.currentSourceId ||
            !!scanProject.currentFloorplanVersionId
          }
          onClose={() => setScanProject(undefined)}
        />
      )}
    </>
  );
}
