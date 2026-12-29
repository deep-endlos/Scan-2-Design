import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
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
import "./dashboard.css";

const labels: Record<PropertyType, string> = {
  apartment: "Apartment",
  villa: "Villa",
  bungalow: "Bungalow",
  office: "Office",
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type Filter = "all" | "progress" | "attention" | "ready";
type Sort = "recent" | "name";
const stages = ["Upload", "Review", "3D model", "Design"] as const;
// How many of the four stages are done for each status.
const doneStages: Record<Project["status"], number> = {
  draft: 0,
  source_uploaded: 1,
  processing: 1,
  source_review: 1,
  layout_review: 2,
  model_review: 3,
  validation_failed: 3,
  ready_for_design: 4,
};
const filterOf = (project: Project): Filter =>
  project.status === "ready_for_design"
    ? "ready"
    : project.status === "validation_failed"
      ? "attention"
      : "progress";
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
function since(value: string) {
  const minutes = Math.round((new Date(value).getTime() - Date.now()) / 60000);
  if (Math.abs(minutes) < 60) return ago.format(minutes, "minute");
  if (Math.abs(minutes) < 1440) return ago.format(Math.round(minutes / 60), "hour");
  if (Math.abs(minutes) < 43200)
    return ago.format(Math.round(minutes / 1440), "day");
  return date.format(new Date(value));
}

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
  const [prefill, setPrefill] = useState("");
  const [scanIntent, setScanIntent] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("recent");
  const [layout, setLayout] = useState<"grid" | "list">("grid");

  // Links from the NestLIKE site open the matching start: ?start=draw|upload|scan&name=...
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const start = params.get("start");
    if (start !== "draw" && start !== "upload" && start !== "scan") return;
    setPrefill((params.get("name") ?? "").trim().slice(0, 120));
    setStarter(start === "draw" ? "rectangle" : "upload");
    setDrawShortcut(start === "draw");
    setFormError(undefined);
    setForm("new");
    history.replaceState(null, "", location.pathname);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void request("listProjects", {
      query: { page, pageSize: 48 },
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

  const counts = useMemo(() => {
    const items = result?.items ?? [];
    return {
      all: items.length,
      progress: items.filter((p) => filterOf(p) === "progress").length,
      attention: items.filter((p) => filterOf(p) === "attention").length,
      ready: items.filter((p) => filterOf(p) === "ready").length,
    };
  }, [result]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (result?.items ?? [])
      .filter(
        (p) =>
          (filter === "all" || filterOf(p) === filter) &&
          (!needle ||
            `${p.name} ${labels[p.propertyType]}`.toLowerCase().includes(needle)),
      )
      .sort((a, b) =>
        sort === "name"
          ? a.name.localeCompare(b.name)
          : b.updatedAt.localeCompare(a.updatedAt),
      );
  }, [result, query, filter, sort]);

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
      <section className="dash-hero" aria-labelledby="dash-title">
        <div className="dash-head">
          <div>
            <p className="eyebrow">Scan To Design</p>
            <h1 id="dash-title">Your projects</h1>
            <p>Draw, upload or scan your home, then furnish it in 3D.</p>
          </div>
          <button
            type="button"
            className="primary"
            disabled={authNeeded}
            onClick={() => {
              setStarter("upload");
              setDrawShortcut(false);
              setScanIntent(false);
              edit("new");
            }}
          >
            New project
          </button>
        </div>
        <ul className="dash-starts">
          <li>
            <button
              type="button"
              disabled={authNeeded}
              onClick={() => {
                setStarter("rectangle");
                setDrawShortcut(true);
                setScanIntent(false);
                edit("new");
              }}
            >
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path d="M6 8h36v32H6zM26 8v14m0 6v12M26 25h16M6 20h12" />
              </svg>
              <strong>Draw floor plan</strong>
              <span>Start from a template and set the walls yourself.</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              disabled={authNeeded}
              onClick={() => {
                setStarter("upload");
                setDrawShortcut(false);
                setScanIntent(false);
                edit("new");
              }}
            >
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path d="M24 32V10m-9 9 9-9 9 9M8 30v8h32v-8" />
              </svg>
              <strong>Upload a plan</strong>
              <span>CAD (DXF), PDF or an image of a drawing.</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              disabled={authNeeded}
              onClick={() => {
                setStarter("upload");
                setDrawShortcut(false);
                setScanIntent(true);
                edit("new");
              }}
            >
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path d="M6 16V8h8m20 0h8v8M6 32v8h8m20 0h8v-8M14 24h20" />
              </svg>
              <strong>Scan your home</strong>
              <span>Capture rooms with a LiDAR phone.</span>
            </button>
          </li>
        </ul>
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
          {form === "new" && scanIntent && (
            <p className="dash-hint">
              Create the project first, then choose <b>Scan house</b> on its
              card to start the capture.
            </p>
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
                defaultValue={form === "new" ? prefill : form.name}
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
        {result && result.items.length > 0 && (
          <div className="dash-bar">
            <input
              type="search"
              className="dash-search"
              placeholder="Search projects"
              aria-label="Search projects"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="dash-chips" role="group" aria-label="Filter by stage">
              {(
                [
                  ["all", "All"],
                  ["progress", "In progress"],
                  ["attention", "Needs attention"],
                  ["ready", "Design ready"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  hidden={key === "attention" && counts.attention === 0}
                  onClick={() => setFilter(key)}
                >
                  {label} <small>{counts[key]}</small>
                </button>
              ))}
            </div>
            <select
              aria-label="Sort projects"
              value={sort}
              onChange={(event) => setSort(event.target.value as Sort)}
            >
              <option value="recent">Recently updated</option>
              <option value="name">Name A–Z</option>
            </select>
            <div className="dash-view" role="group" aria-label="Layout">
              <button
                type="button"
                aria-pressed={layout === "grid"}
                onClick={() => setLayout("grid")}
              >
                Grid
              </button>
              <button
                type="button"
                aria-pressed={layout === "list"}
                onClick={() => setLayout("list")}
              >
                List
              </button>
            </div>
          </div>
        )}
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
          <div className="panel empty dash-empty">
            <h3>No projects yet</h3>
            <p>Pick Draw, Upload or Scan above to create your first layout.</p>
          </div>
        )}
        {!!result?.items.length && visible.length === 0 && (
          <div className="panel empty dash-empty">
            <h3>No projects match</h3>
            <p>Try another search or filter.</p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              Clear filters
            </button>
          </div>
        )}
        {visible.length > 0 && (
          <ul className={`project-grid dash-${layout}`}>
            {visible.map((project) => {
              const done = doneStages[project.status];
              const ready = project.status === "ready_for_design";
              return (
                <li key={project.id} className="project-card">
                  <a
                    className="project-card-top"
                    tabIndex={-1}
                    aria-hidden="true"
                    href={projectPath(project.id)}
                    onClick={(event) => follow(event, project.id)}
                  >
                    <ProjectThumbnail project={project} />
                    <span
                      className={
                        ready
                          ? "badge good"
                          : project.status === "validation_failed"
                            ? "badge bad"
                            : "badge"
                      }
                    >
                      {statusLabel[project.status]}
                    </span>
                  </a>
                  <div className="project-card-body">
                    <div className="eyebrow">
                      {labels[project.propertyType]}
                    </div>
                    <h3>{project.name}</h3>
                    <div
                      className="dash-progress"
                      role="img"
                      aria-label={`${done} of ${stages.length} stages done`}
                    >
                      {stages.map((stage, index) => (
                        <i key={stage} data-done={index < done} title={stage} />
                      ))}
                    </div>
                    <p>
                      {ready ? "Ready to furnish" : `Next: ${stages[Math.min(done, 3)]}`}
                      {" · "}
                      <time
                        dateTime={project.updatedAt}
                        title={date.format(new Date(project.updatedAt))}
                      >
                        {since(project.updatedAt)}
                      </time>
                    </p>
                    <div className="actions">
                      <a
                        className="button primary"
                        aria-label={`Open ${project.name}`}
                        href={projectPath(project.id)}
                        onClick={(event) => follow(event, project.id)}
                      >
                        {ready ? "Open design" : "Continue"}
                      </a>
                      {!ready && (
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
              );
            })}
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
