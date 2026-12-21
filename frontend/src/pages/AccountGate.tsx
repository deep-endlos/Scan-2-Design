// Sign-in for deployments where this service holds the NestLIKE accounts. It
// stays out of the way in the trusted-local prototype and when NestLIKE's own
// sign-in app is configured.
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  fetchWithNestlikeSession,
  nestlikeAuthConfigured,
  SIGNED_OUT_EVENT,
} from "../api/nestlike";

interface Account {
  name?: string;
  email?: string;
  phone?: string;
  isPasswordSet?: boolean;
  s2dVerified: boolean;
}
/** "open" covers both no local accounts and a check still in progress. */
type Session = "open" | "signed-out" | Account;

async function call(path: string, body?: object) {
  const response = await fetchWithNestlikeSession(
    path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const payload = (await response.json().catch(() => undefined)) as
    { user?: Account; error?: { message?: string } } | undefined;
  return { status: response.status, payload };
}

async function send(path: string, body: object) {
  const { status, payload } = await call(path, body);
  if (status >= 300)
    throw new Error(payload?.error?.message ?? "Sign-in failed. Try again.");
}

async function readSession(): Promise<Session> {
  try {
    const { status, payload } = await call("/api/auth/me");
    if (status === 200 && payload?.user) return payload.user;
    return status === 401 && payload?.error ? "signed-out" : "open";
  } catch {
    return "open";
  }
}

const identity = (value: string) =>
  value.includes("@") ? { email: value.trim() } : { phone: value.trim() };

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (action: () => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    void action()
      .catch((failure: unknown) =>
        setError(
          failure instanceof Error ? failure.message : "Sign-in failed.",
        ),
      )
      .finally(() => setBusy(false));
  };
  return { busy, error, submit, setError };
}

function SignIn({ onDone }: { onDone: () => Promise<void> }) {
  const [contact, setContact] = useState("");
  const [secret, setSecret] = useState("");
  const [mode, setMode] = useState<"request" | "code" | "password">("request");
  const { busy, error, submit, setError } = useSubmit();
  const change = (next: typeof mode) => {
    setMode(next);
    setSecret("");
    setError(undefined);
  };
  return (
    <form
      className="panel project-form"
      aria-labelledby="sign-in-title"
      onSubmit={submit(async () => {
        if (mode === "request") {
          await send("/api/user/send-otp", identity(contact));
          change("code");
          return;
        }
        if (mode === "code")
          await send("/api/user/verify-otp", {
            ...identity(contact),
            otp: secret.trim(),
          });
        else
          await send("/api/user/login", {
            email: contact.trim(),
            password: secret,
          });
        await onDone();
      })}
    >
      <h1 id="sign-in-title">Sign in to NestLIKE</h1>
      <label>
        {mode === "password" ? "Email" : "Email or 10-digit mobile number"}
        <input
          required
          autoComplete="username"
          type={mode === "password" ? "email" : "text"}
          value={contact}
          disabled={mode === "code"}
          onChange={(event) => setContact(event.target.value)}
        />
      </label>
      {mode === "code" && (
        <>
          <p role="status">
            If this contact can sign in, a 6-digit code is on its way.
          </p>
          <label>
            Code
            <input
              required
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </label>
        </>
      )}
      {mode === "password" && (
        <label>
          Password
          <input
            required
            type="password"
            autoComplete="current-password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {mode === "request" ? "Send code" : "Sign in"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => change(mode === "request" ? "password" : "request")}
        >
          {mode === "request" ? "Use password" : "Use a one-time code"}
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Verify({ onDone }: { onDone: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, submit } = useSubmit();
  return (
    <form
      className="panel project-form"
      aria-labelledby="verify-title"
      onSubmit={submit(async () => {
        if (!sent) {
          await send("/api/auth/s2d/send-code", {});
          setSent(true);
          return;
        }
        await send("/api/auth/s2d/verify-code", { code: code.trim() });
        await onDone();
      })}
    >
      <h1 id="verify-title">Verify your account</h1>
      <p>Scan To Design needs one extra code before showing your projects.</p>
      {sent && (
        <label>
          Code
          <input
            required
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {sent ? "Verify" : "Send verification code"}
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** The scanner app signs in with a password, which code accounts lack. */
function AppPassword({ onDone }: { onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const { busy, error, submit } = useSubmit();
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Set app password
      </button>
    );
  return (
    <form
      className="panel project-form"
      aria-labelledby="app-password-title"
      onSubmit={submit(async () => {
        await send("/api/user/set-password", { password });
        await onDone();
      })}
    >
      <h2 id="app-password-title">Set app password</h2>
      <p>Use it with your email to sign in to the NestLIKE scanner app.</p>
      <label>
        Password (8 characters or more)
        <input
          required
          autoFocus
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={72}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          Save password
        </button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function AccountGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>("open");
  const check = useCallback(async () => {
    if (!nestlikeAuthConfigured) setSession(await readSession());
  }, []);
  useEffect(() => {
    void check();
    const recheck = () => void check();
    window.addEventListener(SIGNED_OUT_EVENT, recheck);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, recheck);
  }, [check]);

  if (session === "open") return children;
  if (session === "signed-out") return <SignIn onDone={check} />;
  const signOut = () =>
    void call("/api/auth/refresh/logout", {}).finally(() => void check());
  return (
    <>
      <p className="account-bar">
        Signed in as {session.name ?? session.email ?? session.phone}{" "}
        <button type="button" onClick={signOut}>
          Sign out
        </button>
      </p>
      {session.s2dVerified && session.email && !session.isPasswordSet && (
        <AppPassword onDone={check} />
      )}
      {session.s2dVerified ? children : <Verify onDone={check} />}
    </>
  );
}
