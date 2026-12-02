import { useMemo, useState } from "react";
import { CalendarPlus, Clock, Inbox, X } from "lucide-react";
import { VideoCard } from "../components/VideoCard";
import { EmptyState } from "../components/EmptyState";
import { SchedulePicker } from "../components/SchedulePicker";
import { useVault } from "../store/VaultContext";
import { useDialog } from "../store/DialogContext";

export function WatchLaterPage() {
  const { watchLater, scheduleVideo } = useVault();
  const { toast } = useDialog();
  const [promptAnchor, setPromptAnchor] = useState<DOMRect | null>(null);
  const [dismissed, setDismissed] = useState(false);

  // The first video with no plan yet — the "when will you watch this?" nudge.
  const nextUnplanned = useMemo(
    () => watchLater.find((r) => !r.payload?.scheduledFor && !r.payload?.completed),
    [watchLater]
  );
  const unplannedCount = useMemo(
    () =>
      watchLater.filter((r) => !r.payload?.scheduledFor && !r.payload?.completed)
        .length,
    [watchLater]
  );

  return (
    <div className="view">
      <header className="view-head">
        <h1>
          <Clock size={22} /> Watch later
        </h1>
        <p className="view-sub">{watchLater.length} queued</p>
      </header>

      {nextUnplanned && !dismissed ? (
        <div className="plan-nudge" role="status">
          <span className="plan-nudge-ring" aria-hidden="true">
            <CalendarPlus size={18} />
          </span>
          <div className="plan-nudge-copy">
            <strong>“Later” has a habit of never coming.</strong>
            <span>
              {unplannedCount} video{unplannedCount > 1 ? "s have" : " has"} no day yet.
              Pick when you'll watch “{nextUnplanned.payload?.videoTitle || nextUnplanned.video_id}”.
            </span>
          </div>
          <div className="plan-nudge-actions">
            <button
              className="btn-primary sm"
              onClick={(e) => setPromptAnchor(e.currentTarget.getBoundingClientRect())}
            >
              Plan it
            </button>
            <button
              className="icon-btn"
              onClick={() => setDismissed(true)}
              aria-label="Not now"
            >
              <X size={15} />
            </button>
          </div>
          {promptAnchor && (
            <SchedulePicker
              anchor={promptAnchor}
              onClose={() => setPromptAnchor(null)}
              onPick={async (day) => {
                setPromptAnchor(null);
                if (day && nextUnplanned) {
                  await scheduleVideo(nextUnplanned.video_id, day);
                  toast?.("Added to your schedule — reminder set");
                }
              }}
            />
          )}
        </div>
      ) : null}

      {watchLater.length ? (
        <div className="video-grid">
          {watchLater.map((r) => (
            <VideoCard
              key={r.video_id}
              row={r}
              showRemoveWatchLater
              showSchedule
            />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Inbox}
          title="Queue is empty"
          sub="Tap the clock on any video card to add it here."
        />
      )}
    </div>
  );
}
