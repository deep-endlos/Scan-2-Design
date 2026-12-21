import { useEffect } from "react";
import { dashboardPath } from "./routes";

function httpsUrl(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url;
  } catch {
    // An unconfigured deployment can still link to its local dashboard.
  }
  return undefined;
}

export function ScannerFallback() {
  useEffect(() => {
    // The invitation is for the installed scanner. Do not retain it in history.
    if (window.location.hash || window.location.search)
      window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const store = httpsUrl(import.meta.env.VITE_SD_SCANNER_APP_STORE_URL);
  const web = httpsUrl(import.meta.env.VITE_SD_WEB_ORIGIN);
  return (
    <section className="panel scanner-fallback">
      <h1>Open the NestLIKE scanner</h1>
      <p>
        Install the scanner on a compatible iPhone or iPad, then scan the QR
        code on your web project, or sign in with your email and password.
      </p>
      <div className="actions">
        {store && (
          <a
            className="button primary"
            href={store.href}
            referrerPolicy="no-referrer"
          >
            Get the scanner
          </a>
        )}
        <a
          className="button"
          href={web ? new URL(dashboardPath, web).href : dashboardPath}
        >
          Return to projects
        </a>
      </div>
    </section>
  );
}
