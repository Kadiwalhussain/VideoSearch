import type {
  NoteItem,
  PlaylistGroup,
  SearchHit,
  ShotItem,
  VaultRow,
  VaultStats,
} from "../types";
import { rowActivityMs } from "./format";

export function vaultStats(rows: VaultRow[]): VaultStats {
  let marks = 0;
  let shots = 0;
  let notes = 0;
  let watchLater = 0;
  let saved = 0;
  for (const r of rows) {
    const p = r.payload || {};
    const hs = p.highlights || [];
    const ss = p.screenshots || [];
    marks += hs.length;
    shots += ss.length;
    notes += hs.filter((h) => h.note?.trim()).length;
    notes += ss.filter((s) => s.note?.trim()).length;
    if (p.watchLater) watchLater += 1;
    if (p.saved) saved += 1;
  }
  return {
    videos: rows.length,
    marks,
    shots,
    notes,
    watchLater,
    saved,
  };
}

export function watchLaterRows(rows: VaultRow[]): VaultRow[] {
  return rows
    .filter((r) => r.payload?.watchLater)
    .sort(
      (a, b) =>
        (b.payload?.watchLaterAt || 0) - (a.payload?.watchLaterAt || 0)
    );
}

export function savedRows(rows: VaultRow[]): VaultRow[] {
  return rows
    .filter((r) => r.payload?.saved)
    .sort((a, b) => (b.payload?.savedAt || 0) - (a.payload?.savedAt || 0));
}

/** Local start-of-day ms for a given time (defaults to now). */
export function startOfDay(ms = Date.now()): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export interface ScheduleBuckets {
  /** scheduledFor is today and not watched */
  dueToday: VaultRow[];
  /** scheduledFor is before today and not watched — the "did you watch?" set */
  overdue: VaultRow[];
  /** scheduledFor is after today */
  upcoming: VaultRow[];
  /** every scheduled-and-unwatched row, soonest first */
  all: VaultRow[];
}

/** Split scheduled, still-unwatched videos into overdue / today / upcoming. */
export function scheduleBuckets(rows: VaultRow[]): ScheduleBuckets {
  const today = startOfDay();
  const tomorrowDate = new Date(today);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = tomorrowDate.getTime();
  const active = rows
    .filter((r) => r.payload?.scheduledFor && !r.payload?.completed)
    .sort(
      (a, b) => (a.payload?.scheduledFor || 0) - (b.payload?.scheduledFor || 0)
    );
  const dueToday: VaultRow[] = [];
  const overdue: VaultRow[] = [];
  const upcoming: VaultRow[] = [];
  for (const r of active) {
    const day = startOfDay(r.payload!.scheduledFor!);
    if (day < today) overdue.push(r);
    else if (day < tomorrow) dueToday.push(r);
    else upcoming.push(r);
  }
  return { dueToday, overdue, upcoming, all: active };
}

/**
 * Overdue videos that still need a "did you watch this?" answer today —
 * skips ones already answered/snoozed since midnight.
 */
export function needsWatchCheck(rows: VaultRow[]): VaultRow[] {
  const today = startOfDay();
  return scheduleBuckets(rows).overdue.filter(
    (r) => (r.payload?.watchAskedAt || 0) < today
  );
}

/** Unused — Library uses libraryRows (marks/shots too, not only pin flags). */
// export function pinnedRows(rows: VaultRow[]): VaultRow[] { ... }

function hasVaultWork(p: VaultRow["payload"] | undefined): boolean {
  if (!p) return false;
  if (p.saved || p.watchLater || (p.playlists && p.playlists.length)) return true;
  if (p.highlights && p.highlights.length) return true;
  if (p.screenshots && p.screenshots.length) return true;
  if ((p.bioText && p.bioText.trim()) || (p.bioMarkdown && p.bioMarkdown.trim())) {
    return true;
  }
  return false;
}

/** Everything this account already stored — marks, shots, bio, or pinned lists. */
export function libraryRows(rows: VaultRow[]): VaultRow[] {
  return rows
    .filter((r) => hasVaultWork(r.payload))
    .sort((a, b) => (rowActivityMs(b) || 0) - (rowActivityMs(a) || 0));
}

/** Watched, or videos that already have marks/shots in this account. */
export function historyRows(rows: VaultRow[]): VaultRow[] {
  return rows
    .filter((r) => {
      const p = r.payload;
      if (!p) return false;
      if (p.lastViewedAt) return true;
      if ((p.highlights && p.highlights.length) || (p.screenshots && p.screenshots.length)) {
        return true;
      }
      return false;
    })
    .sort((a, b) => (rowActivityMs(b) || 0) - (rowActivityMs(a) || 0));
}

/** Sort playlist videos so the cover / “first” item is most recently active. */
function sortPlaylistRows(list: VaultRow[]): VaultRow[] {
  return [...list].sort((a, b) => {
    const ta = rowActivityMs(a) || 0;
    const tb = rowActivityMs(b) || 0;
    return tb - ta;
  });
}

export function playlistGroups(rows: VaultRow[]): PlaylistGroup[] {
  const map = new Map<string, { name: string; rows: VaultRow[] }>();
  for (const r of rows) {
    for (const name of r.payload?.playlists || []) {
      if (!name) continue;
      const key = name.toLowerCase();
      const g = map.get(key);
      if (g) {
        if (!g.rows.some((x) => x.video_id === r.video_id)) g.rows.push(r);
      } else {
        map.set(key, { name, rows: [r] });
      }
    }
  }
  return [...map.values()]
    .map((g) => ({ ...g, rows: sortPlaylistRows(g.rows) }))
    .sort((a, b) => {
      // Most recently touched playlists first, then alpha
      const aTop = gTopMs(a.rows);
      const bTop = gTopMs(b.rows);
      if (bTop !== aTop) return bTop - aTop;
      return a.name.localeCompare(b.name);
    });
}

function gTopMs(list: VaultRow[]): number {
  let max = 0;
  for (const r of list) {
    const t = rowActivityMs(r) || 0;
    if (t > max) max = t;
  }
  return max;
}

export function allPlaylistNames(rows: VaultRow[]): string[] {
  return playlistGroups(rows).map((g) => g.name);
}

export function allNotes(rows: VaultRow[]): NoteItem[] {
  const out: NoteItem[] = [];
  for (const r of rows) {
    const p = r.payload || {};
    for (const h of p.highlights || []) {
      out.push({
        highlight: h,
        videoId: r.video_id,
        title: p.videoTitle || r.video_id,
        videoUrl: p.videoUrl || `https://www.youtube.com/watch?v=${r.video_id}`,
      });
    }
  }
  return out.sort(
    (a, b) => (b.highlight.createdAt || 0) - (a.highlight.createdAt || 0)
  );
}

export function allShots(rows: VaultRow[]): ShotItem[] {
  const out: ShotItem[] = [];
  for (const r of rows) {
    const p = r.payload || {};
    for (const s of p.screenshots || []) {
      out.push({
        shot: s,
        videoId: r.video_id,
        title: p.videoTitle || r.video_id,
        videoUrl: p.videoUrl || `https://www.youtube.com/watch?v=${r.video_id}`,
      });
    }
  }
  return out.sort((a, b) => (b.shot.createdAt || 0) - (a.shot.createdAt || 0));
}

export function searchVault(rows: VaultRow[], q: string): SearchHit[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const hits: SearchHit[] = [];
  for (const r of rows) {
    const p = r.payload || {};
    const title = p.videoTitle || r.video_id;
    const channel = (p.channelTitle || "").toLowerCase();
    if (title.toLowerCase().includes(query) || channel.includes(query)) {
      hits.push({
        kind: "video",
        videoId: r.video_id,
        title,
        snippet: p.channelTitle
          ? `${title} · ${p.channelTitle}`
          : title,
        score: title.toLowerCase().includes(query) ? 3 : 2.5,
      });
    }
    for (const h of p.highlights || []) {
      const note = (h.note || "").trim();
      if (note.toLowerCase().includes(query)) {
        hits.push({
          kind: "mark",
          videoId: r.video_id,
          title,
          snippet: note,
          time: h.startTime,
          score: 2,
        });
      }
    }
    for (const s of p.screenshots || []) {
      const note = (s.note || "").trim();
      if (note.toLowerCase().includes(query)) {
        hits.push({
          kind: "shot",
          videoId: r.video_id,
          title,
          snippet: note || "Screenshot",
          time: s.videoTime,
          score: 2,
        });
      }
    }
    // Full bio text (description synced from YouTube)
    const bio = (p.bioText || p.bioMarkdown || "").toLowerCase();
    if (bio && bio.includes(query)) {
      const idx = bio.indexOf(query);
      const start = Math.max(0, idx - 40);
      const snip = (p.bioText || p.bioMarkdown || "")
        .slice(start, start + 120)
        .replace(/\s+/g, " ")
        .trim();
      hits.push({
        kind: "video",
        videoId: r.video_id,
        title,
        snippet: (start > 0 ? "…" : "") + snip + "…",
        score: 1.5,
      });
    }
    for (const l of p.studyLinks || []) {
      if (`${l.label} ${l.note || ""} ${l.url}`.toLowerCase().includes(query)) {
        hits.push({ kind: "video", videoId: r.video_id, title, snippet: `${l.label}${l.note ? ` — ${l.note}` : ""}`, score: 2 });
      }
    }
    for (const l of p.sourceLinks || []) {
      const label = (l.label || "").toLowerCase();
      const url = (l.url || "").toLowerCase();
      if (label.includes(query) || url.includes(query)) {
        hits.push({
          kind: "video",
          videoId: r.video_id,
          title,
          snippet: l.label || l.url || "Source link",
          score: 1.8,
        });
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 80);
}

export function recentRows(rows: VaultRow[], n = 8): VaultRow[] {
  return [...rows]
    .sort((a, b) => (rowActivityMs(b) || 0) - (rowActivityMs(a) || 0))
    .slice(0, n);
}

export function findRow(rows: VaultRow[], videoId: string): VaultRow | undefined {
  return rows.find((r) => r.video_id === videoId);
}

export type ResumeInfo = {
  position: number;
  duration: number;
  /** 0–100 */
  pct: number;
  isBreak: boolean;
  finished: boolean;
  updatedAt: number;
};

/** Resume point for a row, or null when there is nothing to resume. */
export function resumeInfo(row: VaultRow): ResumeInfo | null {
  const pr = row.payload?.progress;
  if (!pr || !(pr.position > 0)) return null;
  const duration = pr.duration || row.payload?.durationSec || 0;
  const pct = duration > 0 ? Math.min(100, (pr.position / duration) * 100) : 0;
  const finished =
    duration > 0 && (pr.position >= duration - 20 || pct >= 95);
  return {
    position: pr.position,
    duration,
    pct,
    isBreak: pr.kind === "break",
    finished,
    updatedAt: pr.updatedAt || 0,
  };
}

/** Started but not finished, most recent first — breaks included. */
export function continueWatchingRows(rows: VaultRow[]): VaultRow[] {
  return rows
    .filter((r) => {
      const info = resumeInfo(r);
      return Boolean(info && !info.finished && info.position >= 10);
    })
    .sort(
      (a, b) =>
        (resumeInfo(b)?.updatedAt || 0) - (resumeInfo(a)?.updatedAt || 0)
    );
}
