import { FormEvent, useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { SessionLoader } from "../components/SessionLoader";
import { useSession } from "../store/SessionContext";
import {
  googleStartUrl,
  probeGoogleAuth,
  requestPasswordReset,
  type AuthMode,
} from "../api/auth";
import "./login-welcome.css";

type GateMode = AuthMode | "forgot";

const ASSET = import.meta.env.BASE_URL;

export function LoginPage() {
  const { session, loading, login, applyToken, apiUrl, setApiUrl } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = useState<GateMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [code, setCode] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [status, setStatus] = useState("");
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [googleOn, setGoogleOn] = useState(false);

  useEffect(() => {
    document.documentElement.classList.add("is-welcome-login");
    document.body.classList.add("is-welcome-login");
    return () => {
      document.documentElement.classList.remove("is-welcome-login");
      document.body.classList.remove("is-welcome-login");
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Debounce: apiUrl updates on every keystroke in the Advanced field —
    // don't fire a probe request per character while the user is typing.
    const t = window.setTimeout(() => {
      void probeGoogleAuth(apiUrl).then((on) => {
        if (!cancelled) setGoogleOn(on);
      });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [apiUrl]);

  useEffect(() => {
    const token = searchParams.get("token");
    if (!token || session) return;
    setOauthBusy(true);
    void applyToken({
      token,
      email: searchParams.get("email") || undefined,
      displayName: searchParams.get("name") || undefined,
    })
      .catch((ex) => {
        setErr(true);
        setStatus(ex instanceof Error ? ex.message : "Google sign-in failed");
      })
      .finally(() => {
        setOauthBusy(false);
        setSearchParams({}, { replace: true });
      });
  }, [searchParams, session, applyToken, setSearchParams]);

  if (loading || oauthBusy) {
    return (
      <SessionLoader
        title="Loading session"
        sub="Checking saved sign-in and connecting to your vault…"
      />
    );
  }
  if (session) return <Navigate to="/" replace />;

  const title =
    mode === "register"
      ? "Create account"
      : mode === "forgot" || mode === "reset"
        ? "Reset password"
        : "Welcome back";
  const sub =
    mode === "register"
      ? "Create an account to save and revisit your video moments."
      : mode === "forgot"
        ? "We’ll issue a reset code. On this computer it prints in the vault terminal."
        : mode === "reset"
          ? "Enter the code and a new password."
          : "Sign in to continue to your video library.";
  const submitLabel =
    mode === "register"
      ? "Create account"
      : mode === "forgot"
        ? "Send reset code"
        : mode === "reset"
          ? "Set new password"
          : "Log in";

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(false);
    try {
      if (!email.includes("@")) throw new Error("Enter a valid email address");
      if ((mode === "register" || mode === "reset") && password !== password2) {
        throw new Error("Passwords do not match");
      }
      if (mode === "forgot") {
        setStatus("Sending reset code…");
        const msg = await requestPasswordReset(email, apiUrl);
        setStatus(msg);
        setErr(false);
        setMode("reset");
        return;
      }
      setStatus(
        mode === "register"
          ? "Creating your account…"
          : mode === "reset"
            ? "Updating password…"
            : "Signing in…"
      );
      await login(mode, {
        email,
        password,
        displayName: email.split("@")[0],
        code,
      });
      setStatus("");
    } catch (ex) {
      setErr(true);
      setStatus(ex instanceof Error ? ex.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (next: GateMode) => {
    setMode(next);
    setStatus("");
    setErr(false);
    setCode("");
    setPassword2("");
  };

  const showGoogle = googleOn && mode !== "forgot" && mode !== "reset";

  return (
    <div className="wl">
      <section className="wl-visual" aria-label="About VideoSearch Studio">
        <div className="wl-brand">
          <img src={`${ASSET}logo.png`} alt="" width={38} height={38} />
          <span>VideoSearch <strong>Studio</strong></span>
        </div>

        <div className="wl-story">
          <p className="wl-story-label">Your video library, in focus.</p>
          <h1>Keep the moments that matter.</h1>
          <p>Pick up where you left off. Your saved moments, notes, and screenshots are all here.</p>
          <div className="wl-preview" aria-hidden="true">
            <div className="wl-preview-image"><img src={`${ASSET}product-hero.jpg`} alt="" /></div>
            <div className="wl-preview-bar"><span className="wl-play">▶</span><span className="wl-timeline"><i /></span><span>12:48</span></div>
            <div className="wl-preview-note"><span className="wl-note-icon">✦</span><span><strong>A moment worth keeping</strong><small>Your notes, right where you need them</small></span></div>
          </div>
        </div>
        <p className="wl-visual-footer">Made for curious minds and better recall.</p>
      </section>

      <main className="wl-main">
        <div className="wl-mobile-brand"><img src={`${ASSET}logo.png`} alt="" width={32} height={32} /> VideoSearch Studio</div>
        <div className="wl-card">
          <div className="wl-heading">
            <h2>{title}</h2>
            <p className="wl-card-sub">{sub}</p>
          </div>
          <div className="wl-modes" aria-label="Account options">
            <button type="button" className={`wl-mode${mode !== "register" ? " is-on" : ""}`} onClick={() => switchMode("login")}>Log in</button>
            <button type="button" className={`wl-mode${mode === "register" ? " is-on" : ""}`} onClick={() => switchMode("register")}>Create account</button>
          </div>

            {showGoogle ? (
              <>
                <button
                  type="button"
                  className="wl-google"
                  onClick={() => {
                    const redirect = `${window.location.origin}${ASSET}login`;
                    window.location.href = googleStartUrl(apiUrl, redirect);
                  }}
                >
                  <span className="wl-google-g" aria-hidden="true">
                    G
                  </span>
                  Continue with Google
                </button>
                <div className="wl-or">or</div>
              </>
            ) : null}

            <form className="wl-form" onSubmit={onSubmit} autoComplete="on">
              <label className="wl-field">
                <span>Email</span>
                <input
                  type="email"
                  name="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  placeholder="you@example.com"
                  required
                />
              </label>

              {mode !== "forgot" ? (
                <label className="wl-field">
                  <span>{mode === "reset" ? "New password" : "Password"}</span>
                  <div className="wl-pass-row">
                    <input
                      type={showPass ? "text" : "password"}
                      name="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete={
                        mode === "register" || mode === "reset"
                          ? "new-password"
                          : "current-password"
                      }
                      placeholder={
                        mode === "register" || mode === "reset"
                          ? "At least 10 characters"
                          : "Password"
                      }
                      required
                    />
                    <button
                      type="button"
                      className="wl-pass-toggle"
                      onClick={() => setShowPass((v) => !v)}
                    >
                      {showPass ? "Hide" : "Show"}
                    </button>
                  </div>
                </label>
              ) : null}

              {mode === "register" || mode === "reset" ? (
                <label className="wl-field">
                  <span>Confirm password</span>
                  <input
                    type={showPass ? "text" : "password"}
                    name="password2"
                    value={password2}
                    onChange={(e) => setPassword2(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Type it again"
                    required
                  />
                </label>
              ) : null}

              {mode === "reset" ? (
                <label className="wl-field">
                  <span>Reset code</span>
                  <input
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoComplete="one-time-code"
                    placeholder="Code from vault"
                    required
                  />
                </label>
              ) : null}

              <details className="wl-advanced">
                <summary>Vault connection settings</summary>
                <label className="wl-field">
                  <span>API URL</span>
                  <input
                    type="url"
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8787"
                  />
                </label>
              </details>

              <button type="submit" className="wl-submit" disabled={busy}>
                {submitLabel}
              </button>
              {mode !== "register" ? (
                <button
                  type="button"
                  className="wl-text-link"
                  onClick={() =>
                    switchMode(
                      mode === "forgot" || mode === "reset" ? "login" : "forgot"
                    )
                  }
                >
                  {mode === "forgot" || mode === "reset"
                    ? "Back to log in"
                    : "Forgot password?"}
                </button>
              ) : null}
              <p className={`wl-msg${err ? " is-error" : status ? " is-ok" : ""}`} role="status">
                {status}
              </p>
            </form>

          <p className="wl-fine">Your account connects Studio with the VideoSearch Chrome extension.</p>
        </div>
        <footer className="wl-foot"><span>VideoSearch Studio</span><a href="https://videosearchai.netlify.app/" target="_blank" rel="noopener noreferrer">Visit product site</a></footer>
      </main>
    </div>
  );
}
