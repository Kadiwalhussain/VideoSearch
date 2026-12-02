import { useState } from "react";
import {
  CalendarClock,
  CalendarPlus,
  Check,
  Clock3,
  Play,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useVault } from "../store/VaultContext";
import { useDialog } from "../store/DialogContext";
import { EmptyState } from "../components/EmptyState";
import { SchedulePicker } from "../components/SchedulePicker";
import { startOfDay } from "../lib/vaultSelectors";
import { ytThumb, ytWatchUrl } from "../lib/format";
import type { VaultRow } from "../types";

/** "Today", "Tomorrow", "Yesterday", "3 days ago", or a weekday+date. */
function dayLabel(ms: number): string {
  const today = startOfDay();
  const diff = Math.round((startOfDay(ms) - today) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff < -1) return `${-diff} days ago`;
  if (diff > 1 && diff < 7)
    return new Date(ms).toLocaleDateString(undefined, { weekday: "long" });
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function title(row: VaultRow): string {
  return row.payload?.videoTitle || row.video_id;
}

function ScheduleCard({
  row,
  tone,
  index,
}: {
  row: VaultRow;
  tone: "overdue" | "today" | "upcoming";
  index: number;
}) {
  const { scheduleVideo, libraryAction, recordView } = useVault();
  const { toast } = useDialog();
  const [pick, setPick] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const p = row.payload || {};
  const when = p.scheduledFor || 0;

  const watch = () => {
    recordView(row.video_id);
    window.open(ytWatchUrl(row.video_id), "_blank", "noopener");
  };

  const answered = async (watched: boolean) => {
    setBusy(true);
    try {
      await libraryAction(row.video_id, watched ? "complete" : "snooze_check");
      toast(watched ? "Marked as watched" : "Reminder snoozed until tomorrow", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not update this video", "error");
    } finally { setBusy(false); }
  };

  return (
    <article
      className={`sched-card tone-${tone}`}
      style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
    >
      <button className="sched-thumb" onClick={watch} aria-label="Watch now">
        <img src={ytThumb(row.video_id)} alt="" loading="lazy" />
        <span className="sched-thumb-play">
          <Play size={18} fill="currentColor" />
        </span>
      </button>

      <div className="sched-body">
        <div className={`sched-chip chip-${tone}`}>
          {tone === "overdue" ? <Clock3 size={13} /> : <CalendarClock size={13} />}
          {dayLabel(when)}
        </div>
        <h3>{title(row)}</h3>
        {p.channelTitle ? <p className="sched-channel">{p.channelTitle}</p> : null}

        {tone === "overdue" ? (
          <div className="sched-ask">
            <span className="sched-ask-q">Did you watch this?</span>
            <div className="sched-ask-row">
              <button className="ask-yes" disabled={busy} onClick={() => void answered(true)}>
                <Check size={15} /> Yes, done
              </button>
              <button className="ask-no" disabled={busy} onClick={() => void answered(false)}>
                Not yet
              </button>
              <button className="ask-move" onClick={(e) => setPick(e.currentTarget.getBoundingClientRect())}>
                <RotateCcw size={14} /> Reschedule
              </button>
            </div>
          </div>
        ) : (
          <div className="sched-actions">
            <button className="btn-primary sm" onClick={watch}>
              <Play size={14} /> Watch now
            </button>
            <button className="btn-ghost sm" disabled={busy} onClick={() => void answered(true)}><Check size={14} /> Mark watched</button>
            <button
              className="btn-ghost sm"
              disabled={busy}
              onClick={(e) => setPick(e.currentTarget.getBoundingClientRect())}
            >
              <RotateCcw size={14} /> Reschedule
            </button>
          </div>
        )}
      </div>

      {pick && (
        <SchedulePicker
          anchor={pick}
          current={when}
          title="Move to…"
          onClose={() => setPick(null)}
          onPick={async (day) => {
            setPick(null);
            setBusy(true);
            try { await scheduleVideo(row.video_id, day); toast(day ? "Schedule updated" : "Removed from schedule", "success"); }
            catch (error) { toast(error instanceof Error ? error.message : "Could not update schedule", "error"); }
            finally { setBusy(false); }
          }}
        />
      )}
    </article>
  );
}

/** Watch-later videos that don't have a plan yet — quick "schedule" targets. */
function UnplannedRow({ row }: { row: VaultRow }) {
  const { scheduleVideo } = useVault();
  const { toast } = useDialog();
  const [pick, setPick] = useState<DOMRect | null>(null);
  return (
    <div className="unplanned">
      <img src={ytThumb(row.video_id)} alt="" loading="lazy" />
      <span className="unplanned-title">{title(row)}</span>
      <button
        className="btn-primary sm"
        onClick={(e) => setPick(e.currentTarget.getBoundingClientRect())}
      >
        <CalendarPlus size={14} /> Schedule
      </button>
      {pick && (
        <SchedulePicker
          anchor={pick}
          onClose={() => setPick(null)}
          onPick={async (day) => {
            setPick(null);
            if (day) {
              try { await scheduleVideo(row.video_id, day); toast("Added to your schedule", "success"); }
              catch (error) { toast(error instanceof Error ? error.message : "Could not schedule video", "error"); }
            }
          }}
        />
      )}
    </div>
  );
}

export function SchedulePage() {
  const { overdue, dueToday, upcoming, watchLater } = useVault();
  const unplanned = watchLater.filter(
    (r) => !r.payload?.scheduledFor && !r.payload?.completed
  );
  const total = overdue.length + dueToday.length + upcoming.length;

  return (
    <div className="view">
      <header className="view-head">
        <h1>
          <CalendarClock size={22} /> Schedule
        </h1>
        <p className="view-sub">
          {total ? `${total} planned · ${dueToday.length} due today` : "Plan when to watch"}
        </p>
      </header>

      {!total && !unplanned.length ? (
        <EmptyState
          icon={CalendarClock}
          title="Nothing scheduled yet"
          sub="Open Watch later and tap Schedule on a video to plan the day you'll watch it. Open Studio on the planned day to see your reminder."
        />
      ) : null}

      {overdue.length ? (
        <section className="sched-section">
          <div className="sched-section-head accent-overdue">
            <Clock3 size={16} /> Past scheduled date
            <span className="sched-section-count">{overdue.length}</span>
          </div>
          <div className="sched-grid">
            {overdue.map((r, i) => (
              <ScheduleCard key={r.video_id} row={r} tone="overdue" index={i} />
            ))}
          </div>
        </section>
      ) : null}

      {dueToday.length ? (
        <section className="sched-section">
          <div className="sched-section-head accent-today">
            <Sparkles size={16} /> Today
            <span className="sched-section-count">{dueToday.length}</span>
          </div>
          <div className="sched-grid">
            {dueToday.map((r, i) => (
              <ScheduleCard key={r.video_id} row={r} tone="today" index={i} />
            ))}
          </div>
        </section>
      ) : null}

      {upcoming.length ? (
        <section className="sched-section">
          <div className="sched-section-head accent-upcoming">
            <CalendarClock size={16} /> Coming up
            <span className="sched-section-count">{upcoming.length}</span>
          </div>
          <div className="sched-grid">
            {upcoming.map((r, i) => (
              <ScheduleCard key={r.video_id} row={r} tone="upcoming" index={i} />
            ))}
          </div>
        </section>
      ) : null}

      {unplanned.length ? (
        <section className="sched-section">
          <div className="sched-section-head">
            <CalendarPlus size={16} /> Waiting in Watch later
            <span className="sched-section-count">{unplanned.length}</span>
          </div>
          <div className="unplanned-list">
            {unplanned.slice(0, 12).map((r) => (
              <UnplannedRow key={r.video_id} row={r} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
