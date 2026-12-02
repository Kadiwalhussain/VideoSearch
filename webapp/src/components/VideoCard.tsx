import { Link } from "react-router-dom";
import {
  Bookmark,
  CalendarClock,
  Clock,
  Coffee,
  Play,
  ExternalLink,
  ListPlus,
  Share2,
  StickyNote,
  Trash2,
} from "lucide-react";
import { SchedulePicker } from "./SchedulePicker";
import { activityLabel, formatTime, ytThumb, ytWatchUrl } from "../lib/format";
import { resumeInfo } from "../lib/vaultSelectors";
import type { VaultRow } from "../types";
import { useVault } from "../store/VaultContext";
import { useDialog } from "../store/DialogContext";
import { useSession } from "../store/SessionContext";
import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ShareCardModal } from "./ShareCardModal";
import { filterUsefulSources } from "../lib/sourceFilter";

function looksLikeVideoId(s: string): boolean {
  return /^[A-Za-z0-9_-]{10,12}$/.test(s.trim());
}

function displayTitle(row: VaultRow): string {
  const p = row.payload || {};
  const t = String(p.videoTitle || "").trim();
  if (t && t !== row.video_id && !looksLikeVideoId(t)) return t;
  // last resort: never show empty
  return t || row.video_id;
}

function cardActivityLabel(row: VaultRow): string {
  return activityLabel(row);
}

function VideoCardBase({
  row,
  showRemoveWatchLater,
  playlistName,
  showDelete = false,
  showSchedule = false,
}: {
  row: VaultRow;
  showRemoveWatchLater?: boolean;
  playlistName?: string;
  /** Show delete control (history / library). */
  showDelete?: boolean;
  /** Show the "schedule a day to watch" control. */
  showSchedule?: boolean;
}) {
  const { libraryAction, playlistNames, deleteVideo, recordView, scheduleVideo } =
    useVault();
  const { session } = useSession();
  const { confirm, toast } = useDialog();
  const p = row.payload || {};
  const marks = (p.highlights || []).length;
  const shots = (p.screenshots || []).length;
  const sources = filterUsefulSources(p.sourceLinks).length;
  const noted = (p.highlights || []).filter((h) => h.note?.trim()).length;
  const [busy, setBusy] = useState(false);
  const [plOpen, setPlOpen] = useState(false);
  const [schedAnchor, setSchedAnchor] = useState<DOMRect | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [newPl, setNewPl] = useState("");
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const plBtnRef = useRef<HTMLButtonElement>(null);

  const title = displayTitle(row);
  const resume = resumeInfo(row);
  const canResume = Boolean(resume && !resume.finished && resume.position >= 10);
  const length = resume?.duration || p.durationSec || 0;

  useEffect(() => {
    if (!plOpen) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (plBtnRef.current?.contains(t)) return;
      const menu = document.getElementById(`v-pl-portal-${row.video_id}`);
      if (menu?.contains(t)) return;
      setPlOpen(false);
    };
    const onScroll = () => setPlOpen(false);
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [plOpen, row.video_id]);

  const openPlaylist = () => {
    const el = plBtnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const menuW = 210;
      let left = r.right - menuW;
      if (left < 8) left = 8;
      if (left + menuW > window.innerWidth - 8) {
        left = window.innerWidth - menuW - 8;
      }
      // Open downward if room, else upward
      const spaceBelow = window.innerHeight - r.bottom;
      const top =
        spaceBelow < 220 ? Math.max(8, r.top - 220) : r.bottom + 6;
      setMenuPos({ top, left });
    }
    setPlOpen((o) => !o);
  };

  const run = async (
    action: Parameters<typeof libraryAction>[1],
    pl?: string
  ) => {
    setBusy(true);
    try {
      await libraryAction(row.video_id, action, pl);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Update failed", "error");
    } finally {
      setBusy(false);
      setPlOpen(false);
    }
  };

  const onDelete = async () => {
    const title = displayTitle(row);
    const ok = await confirm({
      title: "Delete video?",
      message: `“${title}” will be removed from History and Library.\n\nAll marks and shots for this video will be deleted. This cannot be undone.`,
      confirmLabel: "Delete video",
      cancelLabel: "Keep video",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteVideo(row.video_id);
      toast("Video deleted from vault", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Delete failed", "error");
    } finally {
      setBusy(false);
    }
  };

  // One clean meta line — never duplicate on the thumbnail
  const metaParts: string[] = [cardActivityLabel(row)];
  if (marks > 0) metaParts.push(`${marks} mark${marks === 1 ? "" : "s"}`);
  if (shots > 0) metaParts.push(`${shots} shot${shots === 1 ? "" : "s"}`);
  if (sources > 0)
    metaParts.push(`${sources} source${sources === 1 ? "" : "s"}`);
  // only show written-note count when it adds signal (not same as marks)
  if (noted > 0 && noted !== marks) {
    metaParts.push(`${noted} written`);
  }
  if (marks === 0 && shots === 0 && sources === 0)
    metaParts.push("No activity yet");
  const metaText = metaParts.join(" · ");

  return (
    <article className="video-card">
      <Link to={`/video/${row.video_id}`} className="v-thumb">
        <img src={ytThumb(row.video_id)} alt="" loading="lazy" />
        <div className="v-play" aria-hidden>
          <span>▶</span>
        </div>
        {resume?.isBreak && canResume ? (
          <span className="v-break-badge" title="You took a break here">
            <Coffee size={12} aria-hidden /> Break · {formatTime(resume.position)}
          </span>
        ) : null}
        {length > 0 ? (
          <span className="v-duration">{formatTime(length)}</span>
        ) : null}
        {resume && resume.pct > 0 ? (
          <div
            className={`v-progress${resume.isBreak ? " is-break" : ""}`}
            role="progressbar"
            aria-label="Watched"
            aria-valuenow={Math.round(resume.pct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <i style={{ width: `${resume.finished ? 100 : resume.pct}%` }} />
          </div>
        ) : null}
      </Link>

      <div className="v-body">
        <h3 title={title}>
          <Link to={`/video/${row.video_id}`}>{title}</Link>
        </h3>
        <p className="v-meta" title={metaText}>
          {metaText}
        </p>

        {/* Full-bleed action bar: primary actions | icon cluster */}
        <div className="v-bar">
          <div className="v-bar-primary">
            <a
              className={`v-bar-watch${canResume ? " is-resume" : ""}`}
              href={ytWatchUrl(
                row.video_id,
                p.videoUrl,
                canResume ? Math.max(0, (resume?.position || 0) - 2) : undefined
              )}
              target="_blank"
              rel="noreferrer"
              title={
                canResume
                  ? `Resume at ${formatTime(resume!.position)}`
                  : "Watch on YouTube"
              }
              onClick={() => recordView(row.video_id)}
            >
              {canResume ? (
                <Play size={14} strokeWidth={2.25} aria-hidden />
              ) : (
                <ExternalLink size={14} strokeWidth={2.25} aria-hidden />
              )}
              <span>{canResume ? `Resume ${formatTime(resume!.position)}` : "Watch"}</span>
            </a>
            <Link className="v-bar-open" to={`/video/${row.video_id}`}>
              <StickyNote size={14} strokeWidth={2.25} aria-hidden />
              <span>Open</span>
            </Link>
          </div>
          <div className="v-bar-icons">
            <button
              type="button"
              className="v-bar-ico"
              disabled={busy}
              title="Share card with notes"
              aria-label="Share card with notes"
              onClick={() => {
                if (!session) {
                  toast("Sign in to share cards", "error");
                  return;
                }
                setShareOpen(true);
              }}
            >
              <Share2 size={15} strokeWidth={2} />
            </button>
            <button
              type="button"
              className={`v-bar-ico ${p.watchLater ? "is-on" : ""}`}
              disabled={busy}
              title="Watch later"
              aria-label="Watch later"
              onClick={() =>
                void run(
                  showRemoveWatchLater
                    ? "unwatch_later"
                    : "toggle_watch_later"
                )
              }
            >
              <Clock size={15} strokeWidth={2} />
            </button>
            {showSchedule ? (
              <button
                type="button"
                className={`v-bar-ico ${p.scheduledFor ? "is-on" : ""}`}
                disabled={busy}
                title={p.scheduledFor ? "Reschedule" : "Schedule to watch"}
                aria-label="Schedule to watch"
                onClick={(e) =>
                  setSchedAnchor(e.currentTarget.getBoundingClientRect())
                }
              >
                <CalendarClock size={15} strokeWidth={2} />
              </button>
            ) : null}
            <button
              type="button"
              className={`v-bar-ico ${p.saved ? "is-on" : ""}`}
              disabled={busy}
              title="Save"
              aria-label="Save"
              onClick={() => void run("toggle_save")}
            >
              <Bookmark size={15} strokeWidth={2} />
            </button>
            <button
              type="button"
              ref={plBtnRef}
              className={`v-bar-ico ${plOpen ? "is-on" : ""}`}
              disabled={busy}
              title="Playlist"
              aria-label="Playlist"
              aria-expanded={plOpen}
              onClick={openPlaylist}
            >
              <ListPlus size={15} strokeWidth={2} />
            </button>
            {showDelete ? (
              <button
                type="button"
                className="v-bar-ico is-danger"
                disabled={busy}
                title="Delete from vault"
                aria-label="Delete from vault"
                onClick={() => void onDelete()}
              >
                <Trash2 size={15} strokeWidth={2} />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {schedAnchor && (
        <SchedulePicker
          anchor={schedAnchor}
          current={p.scheduledFor}
          onClose={() => setSchedAnchor(null)}
          onPick={async (day) => {
            setSchedAnchor(null);
            try {
              await scheduleVideo(row.video_id, day);
              toast(
                day ? "Scheduled — you'll get a reminder" : "Removed from schedule",
                "success"
              );
            } catch (e) {
              toast(e instanceof Error ? e.message : "Could not schedule", "error");
            }
          }}
        />
      )}

      {plOpen &&
        createPortal(
          <div
            id={`v-pl-portal-${row.video_id}`}
            className="v-pl-portal"
            style={{ top: menuPos.top, left: menuPos.left }}
            role="menu"
          >
            <div className="v-pl-menu-title">Playlists</div>
            {playlistNames.length === 0 ? (
              <div className="v-pl-empty">No playlists yet</div>
            ) : (
              playlistNames.map((name) => {
                const on = (p.playlists || []).some(
                  (x) => x.toLowerCase() === name.toLowerCase()
                );
                return (
                  <button
                    key={name}
                    type="button"
                    className={`v-pl-item ${on ? "is-on" : ""}`}
                    onClick={() =>
                      void run(on ? "remove_playlist" : "add_playlist", name)
                    }
                  >
                    {on ? "✓ " : ""}
                    {name}
                  </button>
                );
              })
            )}
            {playlistName ? (
              <button
                type="button"
                className="v-pl-item danger"
                onClick={() => void run("remove_playlist", playlistName)}
              >
                Remove from “{playlistName}”
              </button>
            ) : null}
            <div className="v-pl-new">
              <input
                value={newPl}
                onChange={(e) => setNewPl(e.target.value)}
                placeholder="New playlist"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newPl.trim()) {
                    void run("add_playlist", newPl.trim());
                    setNewPl("");
                  }
                }}
              />
              <button
                type="button"
                onClick={() => {
                  if (newPl.trim()) {
                    void run("add_playlist", newPl.trim());
                    setNewPl("");
                  }
                }}
              >
                Add
              </button>
            </div>
          </div>,
          document.body
        )}

      {session ? (
        <ShareCardModal
          open={shareOpen}
          row={row}
          session={session}
          onClose={() => setShareOpen(false)}
          onToast={toast}
        />
      ) : null}
    </article>
  );
}

/**
 * Untouched rows keep their object identity across vault updates, so a shallow
 * compare keeps a large grid from re-rendering when one card changes.
 */
export const VideoCard = memo(VideoCardBase);
