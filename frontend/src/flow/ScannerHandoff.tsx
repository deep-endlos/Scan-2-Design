import { useEffect, useRef, useState } from "react";
import { scanStatusSchema, type ScanStatus } from "@scan-design/shared";
import {
  errorMessage,
  request,
  RequestError,
  scanRequest,
} from "../api/client";
import { nestlikeLoginUrl } from "../api/nestlike";
import { issueMessages, ScanImport } from "./ScanImport";

function isIOSBrowser() {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

async function preparePairing(id: string, mobile: boolean) {
  const invitation = await request("createScannerPairing", {
    params: { id },
    body: { channel: mobile ? "universal_link" : "qr" },
  });
  const qr = mobile
    ? undefined
    : await (
        await import("qrcode")
      ).toDataURL(invitation.handoffUrl, {
        width: 256,
        margin: 4,
        errorCorrectionLevel: "M",
      });
  return {
    ...invitation,
    qr,
  };
}

type Pairing = Awaited<ReturnType<typeof preparePairing>>;

const latestScan = {
  parse(value: unknown) {
    const { scan } = value as { scan: unknown };
    return scan === null ? null : scanStatusSchema.parse(scan);
  },
};

/** The phone leaves after uploading, so its outcome is reported here. */
function PhoneScanStatus({ id }: { id: string }) {
  const [scan, setScan] = useState<ScanStatus | null>(null);
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await scanRequest(
          `/projects/${encodeURIComponent(id)}/scans/latest`,
          latestScan,
        );
        if (current) setScan(next);
      } catch {
        // The next poll retries.
      }
      if (current) timer = window.setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [id]);

  if (!scan) return null;
  if (["queued", "processing", "candidate_ready"].includes(scan.status))
    return <p role="status">Scan received. Building your floor plan…</p>;
  if (scan.status !== "failed" && scan.status !== "conflict") return null;
  return (
    <div className="notice error" role="alert">
      <p>
        Your last phone scan couldn’t be used.{" "}
        {scan.status === "conflict"
          ? "The project changed while you were scanning."
          : scan.error?.message}{" "}
        Scan again.
      </p>
      <ul>
        {issueMessages(scan.error?.details).map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
    </div>
  );
}

export function ScannerHandoff({
  id,
  replacing = false,
}: {
  id: string;
  replacing?: boolean;
}) {
  if (!replacing) return <PhonePairing id={id} />;
  return (
    <section className="panel scanner-handoff" aria-labelledby="scanner-title">
      <h2 id="scanner-title">Replace with a scan</h2>
      <p>
        The phone app only scans projects without a layout. To replace this one,
        import a RoomPlan JSON export. The existing layout and design stay until
        you confirm.
      </p>
      <ScanImport id={id} />
    </section>
  );
}

function PhonePairing({ id }: { id: string }) {
  const [mobile] = useState(isIOSBrowser);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    id: string;
    attempt: number;
    pairing?: Pairing;
    error?: string;
    authNeeded?: boolean;
  }>();
  const [now, setNow] = useState(Date.now);
  const pending = useRef<
    { id: string; attempt: number; promise: Promise<Pairing> } | undefined
  >(undefined);
  useEffect(() => {
    // Share the initial issuance across development StrictMode effect replays.
    if (pending.current?.attempt !== attempt || pending.current.id !== id)
      pending.current = { id, attempt, promise: preparePairing(id, mobile) };
    let current = true;
    void pending.current.promise.then(
      (pairing) => {
        if (current) {
          setNow(Date.now());
          setResult({ id, attempt, pairing });
        }
      },
      (error: unknown) => {
        if (current)
          setResult({
            id,
            attempt,
            error: errorMessage(error),
            authNeeded:
              error instanceof RequestError &&
              [401, 403].includes(error.status),
          });
      },
    );
    return () => {
      current = false;
    };
  }, [id, mobile, attempt]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const active =
    result?.attempt === attempt && result.id === id ? result : undefined;
  const pairing = active?.pairing;
  const seconds = pairing
    ? Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000))
    : 0;

  return (
    <section className="panel scanner-handoff" aria-labelledby="scanner-title">
      <h2 id="scanner-title">Scan your house</h2>
      <p>
        Use the NestLIKE scanner on a supported LiDAR iPhone or iPad running iOS
        17 or later.
      </p>
      <div className="scanner-steps">
        <p>Capture every room and connecting passage in one session.</p>
        {mobile ? (
          <p>
            Open the scanner to continue with this project. This signs the app
            in to your account.
          </p>
        ) : (
          <p>
            Scan the pairing QR code with your iPhone camera or the scanner app.
            Scanning it signs that phone in to your account, so don’t share it.
          </p>
        )}
      </div>
      {!active && <p role="status">Preparing a secure scanner invitation…</p>}
      {active?.error && (
        <p className="notice error" role="alert">
          {active.error}
        </p>
      )}
      {active?.authNeeded && nestlikeLoginUrl && (
        <a
          className="button"
          href={nestlikeLoginUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Sign in to NestLIKE
        </a>
      )}
      {pairing && seconds > 0 && (
        <div className="scanner-invitation">
          {mobile ? (
            <a
              className="button primary"
              href={pairing.handoffUrl}
              referrerPolicy="no-referrer"
            >
              Open Scanner
            </a>
          ) : (
            <img
              className="scanner-qr"
              src={pairing.qr}
              alt="Scan to pair this project with the NestLIKE scanner"
              width={256}
              height={256}
            />
          )}
          <p>
            Invitation expires in {Math.floor(seconds / 60)}:
            {String(seconds % 60).padStart(2, "0")}
          </p>
        </div>
      )}
      {pairing && seconds === 0 && (
        <p role="status">This invitation has expired.</p>
      )}
      {active && (
        <button type="button" onClick={() => setAttempt((value) => value + 1)}>
          {active.error ? "Try again" : "Generate new invitation"}
        </button>
      )}
      <PhoneScanStatus id={id} />
      <p className="scanner-note">
        You can also sign in to the scanner with your email and password and
        choose this project from the list. If an incomplete scan is interrupted,
        you may need to start the house scan again.
      </p>
      <ScanImport id={id} />
    </section>
  );
}

export function ScannerDialog({
  id,
  replacing,
  onClose,
}: {
  id: string;
  replacing: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="scanner-dialog"
      aria-labelledby="scanner-title"
      onCancel={onClose}
      onClose={onClose}
    >
      <ScannerHandoff id={id} replacing={replacing} />
      <div className="actions">
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
