import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, CalendarClock, X } from "lucide-react";
import { useVault } from "../store/VaultContext";
import { startOfDay } from "../lib/vaultSelectors";

const DISMISS_KEY = "vsa_reminder_dismissed_day";
const NOTIFIED_KEY = "vsa_reminder_notified_day";

function todayKey(): string {
  return new Date(startOfDay()).toISOString().slice(0, 10);
}

/**
 * App-wide "watch today" nudge. Shows a banner above every page when videos are
 * due today or overdue, fires one desktop notification per day, and links to the
 * schedule. Quiet once dismissed for the day.
 */
export function ReminderHost() {
  const nav = useNavigate();
  const { dueToday, overdue } = useVault();
  const [dismissed, setDismissed] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission>(
    typeof Notification !== "undefined" ? Notification.permission : "denied"
  );

  const today = todayKey();
  const dueCount = dueToday.length;
  const overdueCount = overdue.length;
  const has = dueCount + overdueCount > 0;

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY) === today);
    } catch {
      /* private mode */
    }
  }, [today]);

  // One desktop notification per day, only if the user already granted it.
  useEffect(() => {
    if (!has || perm !== "granted") return;
    let last = "";
    try {
      last = localStorage.getItem(NOTIFIED_KEY) || "";
    } catch {
      /* ignore */
    }
    if (last === today) return;
    try {
      const body =
        dueCount > 0
          ? `You planned to watch ${dueCount} video${dueCount > 1 ? "s" : ""} today.`
          : `${overdueCount} video${overdueCount > 1 ? "s" : ""} still waiting — did you watch ${overdueCount > 1 ? "them" : "it"}?`;
      const n = new Notification("VideoSearch — your plan for today", {
        body,
        tag: "vsa-watch-today",
      });
      n.onclick = () => {
        window.focus();
        nav("/schedule");
        n.close();
      };
      localStorage.setItem(NOTIFIED_KEY, today);
    } catch {
      /* notifications unavailable */
    }
  }, [has, perm, today, dueCount, overdueCount, nav]);

  if (!has || dismissed) return null;

  const enable = async () => {
    try {
      const p = await Notification.requestPermission();
      setPerm(p);
    } catch {
      /* ignore */
    }
  };

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, today);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className={`reminder-banner${overdueCount && !dueCount ? " is-overdue" : ""}`} role="status">
      <span className="reminder-ring" aria-hidden="true">
        <CalendarClock size={18} />
      </span>
      <div className="reminder-copy">
        <strong>
          {dueCount > 0
            ? `${dueCount} to watch today`
            : `${overdueCount} waiting for your answer`}
        </strong>
        <span>
          {dueCount > 0 && overdueCount > 0
            ? `Plus ${overdueCount} from earlier — did you watch ${overdueCount > 1 ? "them" : "it"}?`
            : dueCount > 0
              ? "You set these aside for today. Start one now."
              : "Tell us if you watched, or push them to a new day."}
        </span>
      </div>
      <div className="reminder-actions">
        {perm === "default" && (
          <button className="btn-ghost sm" onClick={enable}>
            <Bell size={14} /> Remind me
          </button>
        )}
        <button className="btn-primary sm" onClick={() => nav("/schedule")}>
          View schedule
        </button>
        <button className="icon-btn" onClick={dismiss} aria-label="Dismiss">
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
