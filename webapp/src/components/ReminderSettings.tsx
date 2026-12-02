import { useEffect, useState } from "react";
import { Mail, Send, Loader2 } from "lucide-react";
import { useSession } from "../store/SessionContext";
import { useDialog } from "../store/DialogContext";
import {
  fetchNotifySettings,
  saveNotifySettings,
  sendReminderNow,
} from "../api/vault";

export function ReminderSettings() {
  const { session } = useSession();
  const { toast } = useDialog();
  const [enabled, setEnabled] = useState(false);
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [hasPassword, setHasPassword] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<"" | "save" | "test" | "now">("");

  useEffect(() => {
    if (!session) return;
    fetchNotifySettings(session)
      .then((s) => {
        setEnabled(s.enabled);
        setEmail(s.email);
        setHasPassword(s.hasPassword);
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, [session]);

  const save = async (test = false) => {
    if (!session) return;
    setBusy(test ? "test" : "save");
    try {
      const r = await saveNotifySettings(session, {
        enabled,
        email: email.trim(),
        smtpPass: pass, // empty keeps the stored one
        test,
      });
      setHasPassword(r.hasPassword);
      setPass("");
      toast?.(r.message || "Saved", "success");
    } catch (e) {
      toast?.(e instanceof Error ? e.message : "Could not save", "error");
    } finally {
      setBusy("");
    }
  };

  const sendNow = async () => {
    if (!session) return;
    setBusy("now");
    try {
      const r = await sendReminderNow(session);
      toast?.(r.message || (r.ok ? "Sent" : "Failed"), r.ok ? "success" : "error");
    } catch (e) {
      toast?.(e instanceof Error ? e.message : "Could not send", "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="glass-card pad reminder-settings">
      <div className="card-head">
        <h3>
          <Mail size={16} /> Email reminders
        </h3>
        <label className="switch">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!loaded}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span className="switch-track" aria-hidden="true" />
        </label>
      </div>
      <p className="view-sub">
        Get an email each morning listing the videos you scheduled for that day.
        Sent from your own inbox — paste an app password (Gmail: Account →
        Security → App passwords).
      </p>

      <label className="field-lite">
        <span>Email address</span>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@gmail.com"
          autoComplete="email"
        />
      </label>
      <label className="field-lite">
        <span>App password {hasPassword ? "· saved" : ""}</span>
        <input
          type="password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          placeholder={hasPassword ? "•••••••• (leave blank to keep)" : "16-character app password"}
          autoComplete="off"
        />
      </label>

      <div className="reminder-btns">
        <button className="btn-primary sm" disabled={!!busy} onClick={() => save(false)}>
          {busy === "save" ? <Loader2 size={14} className="spin" /> : null} Save
        </button>
        <button className="btn-ghost sm" disabled={!!busy} onClick={() => save(true)}>
          {busy === "test" ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
          Send test
        </button>
        <button className="btn-ghost sm" disabled={!!busy} onClick={sendNow}>
          {busy === "now" ? <Loader2 size={14} className="spin" /> : null}
          Email today's list now
        </button>
      </div>
    </section>
  );
}
