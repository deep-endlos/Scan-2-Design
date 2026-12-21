import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { idSchema } from "@scan-design/shared";
import { AccountGate } from "./AccountGate";
import { Dashboard } from "./Dashboard";
import { ScannerFallback } from "./ScannerFallback";
import { dashboardPath as base, projectPath } from "./routes";

const ProjectPage = lazy(() =>
  import("./ProjectPage").then(({ ProjectPage }) => ({ default: ProjectPage })),
);

function getRoute(path: string) {
  if (path === "/pair" || path === "/pair/")
    return { kind: "scanner-fallback" } as const;
  if (["/", base, base + "/"].includes(path))
    return { kind: "dashboard" } as const;
  const match = /^\/scan-design\/projects\/([^/]+)(\/design-studio)?\/?$/.exec(
    path,
  );
  try {
    const id = idSchema.safeParse(decodeURIComponent(match?.[1] ?? ""));
    if (match && id.success)
      return { kind: "project", id: id.data, studio: !!match[2] } as const;
  } catch {
    // Encoded paths with invalid percent escapes are unknown routes.
  }
  return { kind: "missing" } as const;
}

export function App() {
  const [path, setPath] = useState(window.location.pathname);
  const dirty = useRef(false);
  const currentPath = useRef(path);
  const route = getRoute(path);
  const onDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  useEffect(() => {
    const update = () => {
      const previous = getRoute(currentPath.current);
      const path = window.location.pathname;
      const next = getRoute(path);
      const sameProject =
        previous.kind === "project" &&
        next.kind === "project" &&
        next.id === previous.id;
      if (
        dirty.current &&
        !sameProject &&
        !window.confirm("Leave this project with unsaved changes?")
      ) {
        window.history.pushState(null, "", currentPath.current);
        return;
      }
      currentPath.current = path;
      setPath(path);
    };
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);

  function openProject(id: string) {
    const next = projectPath(id);
    window.history.pushState(null, "", next);
    currentPath.current = next;
    setPath(next);
    window.scrollTo(0, 0);
    document.getElementById("main")?.focus();
  }

  function setStudioPath(id: string, studio: boolean) {
    const next = projectPath(id, studio);
    if (window.location.pathname !== next)
      window.history.replaceState(null, "", next);
    currentPath.current = next;
    setPath(next);
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="shell header-inner">
          <a
            href={base}
            className="wordmark"
            aria-label="NestLIKE project dashboard"
          >
            <span aria-hidden="true" className="brand-mark">
              <i />
              <i />
              <i />
            </span>
            <span>
              Nest<span>LIKE</span>
              <small>Scan To Design</small>
            </span>
          </a>
          {route.kind === "project" && (
            <a className="header-link" href={base}>
              All projects
            </a>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1} className="shell">
        {route.kind === "scanner-fallback" ? (
          <ScannerFallback />
        ) : (
          <AccountGate>
            {route.kind === "dashboard" && <Dashboard onOpen={openProject} />}
            {route.kind === "project" && (
              <Suspense fallback={<p role="status">Opening project…</p>}>
                <ProjectPage
                  key={route.id}
                  id={route.id}
                  studioRoute={route.studio}
                  onStudioPath={(studio) => setStudioPath(route.id, studio)}
                  onDirty={onDirty}
                />
              </Suspense>
            )}
            {route.kind === "missing" && (
              <section className="panel">
                <h1>Page unavailable</h1>
                <a href={base}>Go to projects</a>
              </section>
            )}
          </AccountGate>
        )}
      </main>
    </>
  );
}
