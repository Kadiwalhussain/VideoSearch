/**
 * Content script — ALWAYS shows a green VideoSearch AI control on watch pages.
 * ML code is lazy-loaded so model failures never hide the UI.
 */

import "../dom/trustedHtml";
import { matchWatchHotkey, type HotkeyAction } from "./hotkeys";
import {
  SearchPanel,
  injectSearchPanelStyles,
  type QueryMode,
} from "../ui/SearchPanel";
import type { VideoTopic } from "../topics/extractTopics";
import type { RawCaptionSegment, VideoIndex } from "../types/schema";
import type { SentimentReport } from "../comments/analyzeSentiment";
// Type-only — do NOT value-import chatRag (it pulls MiniLM into the UI bundle)
import type { ChatMessage } from "../qa/chatRag";
import type { VideoHighlight } from "../zx/highlightsStore";
import type { VideoScreenshot } from "../zx/screenshotStore";

function newMessageId(): string {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const ROOT_ID = "videosearch-ai-root";
const SLOT_ID = "videosearch-ai-actions-slot";
const LOG = "[VideoSearch AI]";

const sessionIndex = new Map<string, VideoIndex>();
const sessionSegments = new Map<string, RawCaptionSegment[]>();
const sessionTopics = new Map<
  string,
  { topics: VideoTopic[]; source: "chapters" | "llm" | "local" | "mixed" }
>();
const sessionComments = new Map<string, SentimentReport>();
const sessionChat = new Map<string, ChatMessage[]>();
const sessionHighlights = new Map<string, VideoHighlight[]>();
const sessionScreenshots = new Map<string, VideoScreenshot[]>();
const commentJobs = new Map<string, Promise<void>>();
const indexingJobs = new Map<string, Promise<VideoIndex | null>>();
/**
 * Heavy per-video data (transcript, embeddings, topics, mood, chat) is kept
 * for the last few videos only, so a long watch session never grows the tab.
 * Marks/notes/shots are persisted in their stores and reload on mount, so
 * their in-memory copies are held for the active video alone.
 */
const MAX_RECENT_VIDEOS = 3;
const recentVideos: string[] = [];

function touchRecentVideo(videoId: string): void {
  const at = recentVideos.indexOf(videoId);
  if (at >= 0) recentVideos.splice(at, 1);
  recentVideos.push(videoId);
  if (recentVideos.length > MAX_RECENT_VIDEOS) {
    recentVideos.splice(0, recentVideos.length - MAX_RECENT_VIDEOS);
  }
  // Sweep every key, not just the evicted one: a job for a video we already
  // left can finish late and re-add its entry.
  const keep = new Set(recentVideos);
  const sweep = (map: Map<string, unknown>, ids: Set<string>) => {
    for (const id of [...map.keys()]) if (!ids.has(id)) map.delete(id);
  };
  for (const map of [
    sessionIndex,
    sessionSegments,
    sessionTopics,
    sessionComments,
    sessionChat,
  ] as Map<string, unknown>[]) {
    sweep(map, keep);
  }
  const current = new Set([videoId]);
  sweep(sessionHighlights, current);
  sweep(sessionScreenshots, current);
}

/** Avoid re-importing the same YouTube playlist in one tab session */
const importedYtPlaylists = new Set<string>();
let chatBusy = false;
let timelineReady = false;

async function ensureTopics(
  videoId: string,
  index: VideoIndex,
  panel: SearchPanel
): Promise<{
  topics: VideoTopic[];
  source: "chapters" | "llm" | "local" | "mixed";
}> {
  // Deliberately not cached on videoId alone: this only runs once per real
  // video mount (mountPanel bails out early for re-renders of the same
  // still-open video), so always recomputing here means revisiting a video
  // you left and came back to re-checks for official YouTube chapters and
  // re-derives topics, instead of replaying whatever this tab happened to
  // cache the first time it saw the video.

  // Soft progress only — SearchPanel keeps search unlocked once index exists
  panel.setStatus({
    kind: "indexing",
    message: "Finding main topics…",
  });

  // Dynamic import keeps LLM helpers out of the first paint path
  const { resolveTopics } = await import("../topics/resolveTopics");
  const result = await resolveTopics(
    videoId,
    index.chunks,
    index.captionTrackHash,
    (msg) => panel.setStatus({ kind: "indexing", message: msg })
  );

  sessionTopics.set(videoId, result);
  console.info(
    LOG,
    `Topics (${result.source}) for ${videoId}:`,
    result.topics.map((t) => t.label)
  );
  return result;
}

function readyStatus(
  index: VideoIndex,
  fromCache: boolean,
  topics: VideoTopic[],
  topicSource: "chapters" | "llm" | "local" | "mixed"
) {
  return {
    kind: "ready" as const,
    chunkCount: index.chunks.length,
    fromCache,
    topics,
    topicSource,
  };
}

/**
 * Lazy-load comments + ML sentiment for THIS video only.
 * Cache is keyed by videoId + fingerprint so moods never leak across videos.
 */
async function loadComments(
  videoId: string,
  panel: SearchPanel,
  force = false
): Promise<void> {
  // Stale cache guard
  const cached = sessionComments.get(videoId);
  if (!force && cached && cached.videoId === videoId) {
    panel.setCommentsState({ kind: "ready", report: cached });
    return;
  }
  if (force) sessionComments.delete(videoId);

  if (!force && commentJobs.has(videoId)) {
    return commentJobs.get(videoId)!;
  }

  const job = (async () => {
    // Bail if user navigated away mid-job
    const stillHere = () => activeVideoId === videoId && activePanel === panel;

    panel.setCommentsState({
      kind: "loading",
      message: "Fetching this video’s comments…",
    });

    try {
      const { fetchYouTubeComments } = await import(
        "../comments/fetchYouTubeComments"
      );
      const { analyzeComments } = await import(
        "../comments/analyzeSentiment"
      );

      const fetched = await fetchYouTubeComments(videoId, {
        maxComments: 200,
        onProgress: (n) => {
          if (!stillHere()) return;
          panel.setCommentsState({
            kind: "loading",
            message: n
              ? `Reading comments… ${n}`
              : "Fetching this video’s comments…",
          });
        },
      });

      if (!stillHere()) return;

      if (fetched.videoId !== videoId) {
        throw new Error("Comment fetch returned a different video id");
      }

      if (fetched.comments.length === 0) {
        panel.setCommentsState({
          kind: "empty",
          message:
            "No comments found for this video yet. Scroll the comments section, then tap Refresh.",
        });
        return;
      }

      panel.setCommentsState({
        kind: "loading",
        message: `AI scoring ${fetched.comments.length} comments…`,
      });

      const report = await analyzeComments(videoId, fetched.comments, {
        totalReported: fetched.totalReported,
        truncated: fetched.truncated,
        onProgress: (msg, ratio) => {
          if (!stillHere()) return;
          panel.setCommentsState({
            kind: "loading",
            message:
              typeof ratio === "number"
                ? `${msg} (${Math.round(ratio * 100)}%)`
                : msg,
          });
        },
      });

      if (!stillHere()) return;

      // Hard guard against cross-video pollution
      if (report.videoId !== videoId) {
        throw new Error("Sentiment report video mismatch");
      }

      sessionComments.set(videoId, report);
      console.info(
        LOG,
        `Mood for ${videoId}:`,
        report.engine,
        report.overallLabel,
        `${report.positivePct}% / ${report.negativePct}% / ${report.neutralPct}%`,
        "fp:",
        report.fingerprint.slice(0, 40),
        "themes:",
        report.themes.map((t) => t.phrase)
      );
      panel.setCommentsState({ kind: "ready", report });
    } catch (err) {
      if (!stillHere()) return;
      console.error(LOG, "Comment sentiment failed:", err);
      panel.setCommentsState({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to analyze comments",
      });
    }
  })();

  commentJobs.set(videoId, job);
  try {
    await job;
  } finally {
    commentJobs.delete(videoId);
  }
}

console.info(LOG, "content script evaluating", location.href);

const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function isWatchPage(): boolean {
  try {
    const path = window.location.pathname;
    if (
      path === "/watch" &&
      new URLSearchParams(window.location.search).has("v")
    ) {
      return true;
    }
    if (/^\/(shorts|live|embed)\//.test(path)) return true;
    if (document.querySelector("ytd-watch-flexy[video-id]")) return true;
    return false;
  } catch {
    return false;
  }
}

function extractVideoId(): string | null {
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get("v")?.trim();
    if (v && YT_VIDEO_ID_RE.test(v)) return v;
    if (v) return v;

    const path = url.pathname;
    for (const re of [
      /^\/shorts\/([A-Za-z0-9_-]{11})/,
      /^\/live\/([A-Za-z0-9_-]{11})/,
      /^\/embed\/([A-Za-z0-9_-]{11})/,
    ]) {
      const m = path.match(re);
      if (m) return m[1];
    }
  } catch {
    /* ignore */
  }

  try {
    const flexy = document.querySelector("ytd-watch-flexy");
    const id =
      flexy?.getAttribute("video-id") || flexy?.getAttribute("videoId");
    if (id && id.trim()) return id.trim();
  } catch {
    /* ignore */
  }

  return null;
}

function findActionsRow(): HTMLElement | null {
  const selectors = [
    "#actions #top-level-buttons-computed",
    "ytd-watch-metadata #actions #top-level-buttons-computed",
    "#actions ytd-menu-renderer #top-level-buttons-computed",
    "ytd-watch-metadata #actions",
    "#top-row #actions",
    "#below #actions",
    "#menu-container #top-level-buttons-computed",
    "#owner-and-actions #actions",
    "#actions",
  ];
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.isConnected && visibleRect(el)) return el;
  }
  return null;
}

function findTopRow(): HTMLElement | null {
  const selectors = [
    "ytd-watch-metadata #top-row",
    "#above-the-fold #top-row",
    "#top-row.ytd-watch-metadata",
    "ytd-watch-metadata #owner-and-actions",
    "#owner-and-actions",
  ];
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.isConnected && visibleRect(el)) return el;
  }
  return null;
}

function removeActionsSlot(): void {
  document.getElementById(SLOT_ID)?.remove();
}

function hideActionsSlot(): void {
  const slot = document.getElementById(SLOT_ID);
  if (!slot) return;
  slot.style.setProperty("width", "0", "important");
  slot.style.setProperty("min-width", "0", "important");
  slot.style.setProperty("max-width", "0", "important");
  slot.style.setProperty("flex", "0 0 0px", "important");
  slot.style.setProperty("margin", "0", "important");
  slot.style.setProperty("height", "0", "important");
  slot.style.setProperty("min-height", "0", "important");
}

/** Reserve space in YouTube's owner | actions row so Like/Share are not covered. */
function ensureActionsSlot(pillW: number, pillH: number): HTMLElement | null {
  const w = Math.max(132, Math.round(pillW));
  const h = Math.max(36, Math.round(pillH));
  let slot = document.getElementById(SLOT_ID) as HTMLElement | null;
  if (!slot) {
    slot = document.createElement("div");
    slot.id = SLOT_ID;
    slot.setAttribute("aria-hidden", "true");
  }
  const applySize = () => {
    slot!.style.setProperty("flex", `0 0 ${w}px`, "important");
    slot!.style.setProperty("width", `${w}px`, "important");
    slot!.style.setProperty("min-width", `${w}px`, "important");
    slot!.style.setProperty("max-width", `${w}px`, "important");
    slot!.style.setProperty("height", `${h}px`, "important");
    slot!.style.setProperty("min-height", `${h}px`, "important");
    slot!.style.setProperty("margin", "0 8px", "important");
    slot!.style.setProperty("padding", "0", "important");
    slot!.style.setProperty("border", "0", "important");
    slot!.style.setProperty("align-self", "center", "important");
    slot!.style.setProperty("pointer-events", "none", "important");
    slot!.style.setProperty("visibility", "hidden", "important");
    slot!.style.setProperty("display", "block", "important");
    slot!.style.setProperty("box-sizing", "border-box", "important");
    slot!.style.setProperty("overflow", "hidden", "important");
    slot!.style.setProperty("flex-shrink", "0", "important");
    slot!.style.setProperty("flex-grow", "0", "important");
  };
  applySize();

  const topRow = findTopRow();
  const actionsInRow =
    topRow?.querySelector<HTMLElement>(":scope > #actions") ||
    topRow?.querySelector<HTMLElement>("#actions");
  if (topRow && actionsInRow) {
    if (slot.parentElement !== topRow || slot.nextElementSibling !== actionsInRow) {
      topRow.insertBefore(slot, actionsInRow);
    }
    applySize();
    return slot;
  }

  const buttons = findActionsRow();
  if (buttons) {
    if (slot.parentElement !== buttons || slot !== buttons.firstElementChild) {
      buttons.insertBefore(slot, buttons.firstChild);
    }
    applySize();
    return slot;
  }
  return null;
}

function visibleRect(el: Element): DOMRect | null {
  try {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    if (r.bottom < 0 || r.top > window.innerHeight) return null;
    if (r.right < 0 || r.left > window.innerWidth) return null;
    return r;
  } catch {
    return null;
  }
}

function clearInlinePlacement(wrap: HTMLElement): void {
  wrap.style.removeProperty("top");
  wrap.style.removeProperty("left");
  wrap.style.removeProperty("right");
  wrap.style.removeProperty("bottom");
  wrap.style.removeProperty("transform");
}

function attachToHtml(wrap: HTMLElement): void {
  wrap.setAttribute("data-vsa-float", "1");
  wrap.removeAttribute("data-vsa-docked");
  if (wrap.parentElement !== document.documentElement) {
    document.documentElement.appendChild(wrap);
  }
}

/** Expanded panel: overlay on <html> so YouTube cannot destroy it. */
function placeRoot(wrap: HTMLElement): void {
  hideActionsSlot();
  attachToHtml(wrap);
  wrap.removeAttribute("data-vsa-anchor");
  wrap.removeAttribute("data-vsa-place");
  clearInlinePlacement(wrap);
}

function setFixedBox(
  wrap: HTMLElement,
  top: number,
  left: number,
  anchor: string
): void {
  const t = Math.round(top);
  const l = Math.round(left);
  const key = `${anchor}:${t}:${l}`;
  if (
    wrap.getAttribute("data-vsa-place") === key &&
    wrap.parentElement === document.documentElement
  ) {
    return;
  }
  wrap.setAttribute("data-vsa-anchor", anchor);
  wrap.setAttribute("data-vsa-place", key);
  wrap.style.setProperty("position", "fixed", "important");
  wrap.style.setProperty("top", `${t}px`, "important");
  wrap.style.setProperty("left", `${l}px`, "important");
  wrap.style.setProperty("right", "auto", "important");
  wrap.style.setProperty("bottom", "auto", "important");
  wrap.style.setProperty("transform", "none", "important");
}

/**
 * Collapsed pill stays on <html> (YouTube rebuilds Like/Share and would
 * destroy a docked node). A hidden spacer in #top-row between #owner and
 * #actions reserves the same width so YT buttons shift instead of colliding.
 */
function placeCollapsed(wrap: HTMLElement): void {
  attachToHtml(wrap);
  const pillW = wrap.offsetWidth || 156;
  const pillH = wrap.offsetHeight || 36;
  const margin = 12;
  const maxLeft = Math.max(margin, window.innerWidth - pillW - margin);
  const maxTop = Math.max(margin, window.innerHeight - pillH - margin);

  if (document.fullscreenElement) {
    hideActionsSlot();
    setFixedBox(
      wrap,
      Math.max(margin, window.innerHeight - pillH - 80),
      maxLeft,
      "fullscreen"
    );
    return;
  }

  const slot = ensureActionsSlot(pillW, pillH);
  const slotRect = slot ? visibleRect(slot) : null;
  if (slotRect && slotRect.width >= 80) {
    const top = slotRect.top + (slotRect.height - pillH) / 2;
    setFixedBox(
      wrap,
      Math.min(maxTop, Math.max(margin, top)),
      Math.min(maxLeft, Math.max(margin, slotRect.left)),
      "slot"
    );
    return;
  }

  const topRow = findTopRow();
  const topRect = topRow ? visibleRect(topRow) : null;
  if (topRect) {
    setFixedBox(
      wrap,
      Math.min(maxTop, Math.max(margin, topRect.top)),
      Math.min(maxLeft, Math.max(margin, topRect.right - pillW)),
      "row-fallback"
    );
    return;
  }

  const player = document.querySelector<HTMLElement>(
    "#movie_player, ytd-player, #player, #shorts-player"
  );
  const playerRect = player ? visibleRect(player) : null;
  if (playerRect) {
    setFixedBox(
      wrap,
      Math.min(maxTop, Math.max(margin, playerRect.top + 12)),
      Math.min(maxLeft, Math.max(margin, playerRect.right - pillW - 12)),
      "player"
    );
    return;
  }

  setFixedBox(wrap, 64, maxLeft, "fallback");
}

function syncPanelPlacement(open: boolean): void {
  const wrap = document.getElementById(ROOT_ID);
  if (!wrap) return;
  if (open) placeRoot(wrap);
  else placeCollapsed(wrap);
}

function seekTo(seconds: number): void {
  // MAIN-world player.seekTo + <video> fallback (see src/player/seekTo.ts)
  void import("../player/seekTo").then(({ seekTo: doSeek }) => {
    doSeek(seconds);
  });
}

const COLLECTION_ID = "vsa-video-collection";

/** A separate, per-video review shelf underneath the YouTube player. */
function renderVideoCollection(videoId: string, shots: VideoScreenshot[]): void {
  if (activeVideoId !== videoId) return;
  const below = document.querySelector<HTMLElement>("ytd-watch-flexy #primary #below");
  if (!below) return;
  let host = document.getElementById(COLLECTION_ID);
  if (!host) {
    host = document.createElement("section");
    host.id = COLLECTION_ID;
    host.setAttribute("aria-label", "VideoSearch captures for this video");
    host.attachShadow({ mode: "open" });
  }
  if (host.parentElement !== below || below.firstElementChild !== host) below.prepend(host);
  const root = host.shadowRoot!;
  root.replaceChildren();
  const style = document.createElement("style");
  style.textContent = `
    :host{display:block;margin:16px 0;font-family:YouTube Sans,Roboto,Arial,sans-serif;color:#eff3fb}
    *{box-sizing:border-box}.shelf{border:1px solid #344258;border-radius:18px;background:#151e2c;padding:20px;box-shadow:0 12px 32px #0002}
    .head{display:flex;justify-content:space-between;align-items:center;gap:12px}.head h2{font-size:17px;letter-spacing:-.02em;margin:0;font-weight:700}.head p{margin:5px 0 0;color:#a7b5c9;font-size:13px}.count{color:#c5d5ff;background:#283957;border-radius:20px;padding:6px 10px;font-size:12px;white-space:nowrap}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-top:17px}.card{overflow:hidden;background:#101722;border:1px solid #344258;border-radius:12px}.image{display:block;width:100%;aspect-ratio:16/9;padding:0;border:0;background:#080c13;cursor:pointer}.image img{width:100%;height:100%;object-fit:cover;display:block}.image:hover img{opacity:.85}.body{padding:11px}.time{border:0;padding:0;background:none;color:#b2c7ff;font-weight:700;font-size:12px;cursor:pointer}.note{margin:7px 0 0;color:#d3ddeb;font-size:12px;line-height:1.45;overflow-wrap:anywhere}.empty{margin:16px 0 0;padding:22px;border:1px dashed #3c4e6a;border-radius:12px;color:#a7b5c9;font-size:13px}.image:focus-visible,.time:focus-visible{outline:2px solid #adc4ff;outline-offset:-2px}
    @media(max-width:500px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.shelf{padding:15px}}
  `;
  root.appendChild(style);
  const shelf = document.createElement("div"); shelf.className = "shelf";
  const head = document.createElement("div"); head.className = "head";
  const copy = document.createElement("div");
  const title = document.createElement("h2"); title.textContent = "Your video collection";
  const subtitle = document.createElement("p"); subtitle.textContent = "Your notes and captured frames in timeline order";
  copy.append(title, subtitle);
  const notes = (sessionHighlights.get(videoId) ?? []).filter((h) => !h.screenshotId);
  const count = document.createElement("span"); count.className = "count"; count.textContent = `${shots.length + notes.length} saved`;
  head.append(copy, count); shelf.appendChild(head);
  if (!shots.length && !notes.length) {
    const empty = document.createElement("p"); empty.className = "empty"; empty.textContent = "Use Mark or Shot on the player to save a moment here."; shelf.appendChild(empty);
  } else {
    const grid = document.createElement("div"); grid.className = "grid";
    const entries = [
      ...shots.map((shot) => ({ time: shot.videoTime, shot, highlight: undefined as VideoHighlight | undefined })),
      ...notes.map((highlight) => ({ time: highlight.startTime, highlight, shot: undefined as VideoScreenshot | undefined })),
    ].sort((a, b) => a.time - b.time);
    for (const entry of entries) {
      if (entry.highlight) {
        const card = document.createElement("article"); card.className = "card";
        const body = document.createElement("div"); body.className = "body";
        const time = document.createElement("button"); time.type = "button"; time.className = "time"; time.textContent = formatCollectionTime(entry.time); time.addEventListener("click", () => seekTo(entry.time));
        const note = document.createElement("p"); note.className = "note"; note.textContent = entry.highlight.note?.trim() || "Saved moment"; body.append(time, note); card.appendChild(body); grid.appendChild(card); continue;
      }
      const shot = entry.shot!;
      const card = document.createElement("article"); card.className = "card";
      const image = document.createElement("button"); image.type = "button"; image.className = "image"; image.setAttribute("aria-label", `Play from ${formatCollectionTime(shot.videoTime)}`);
      const img = document.createElement("img"); img.src = shot.dataUrl || shot.cloudUrl || ""; img.alt = ""; img.loading = "lazy"; image.appendChild(img); image.addEventListener("click", () => seekTo(shot.videoTime));
      const body = document.createElement("div"); body.className = "body";
      const time = document.createElement("button"); time.type = "button"; time.className = "time"; time.textContent = formatCollectionTime(shot.videoTime); time.addEventListener("click", () => seekTo(shot.videoTime)); body.appendChild(time);
      if (shot.note?.trim()) { const note = document.createElement("p"); note.className = "note"; note.textContent = shot.note; body.appendChild(note); }
      card.append(image, body); grid.appendChild(card);
    }
    shelf.appendChild(grid);
  }
  root.appendChild(shelf);
}
function formatCollectionTime(seconds: number): string {
  const n = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(n / 3600); const minutes = Math.floor(n / 60) % 60; const secs = n % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : `${minutes}:${String(secs).padStart(2, "0")}`;
}

async function paintHighlights(
  videoId: string,
  panel: SearchPanel,
  list?: VideoHighlight[]
): Promise<void> {
  // A save that finishes after the user moved on (e.g. note popup still open
  // during navigation) is already persisted — just don't paint it here.
  if (activeVideoId !== videoId || activePanel !== panel) return;
  const items = list ?? sessionHighlights.get(videoId) ?? [];
  sessionHighlights.set(videoId, items);
  panel.setHighlights(items);

  const shots = sessionScreenshots.get(videoId) ?? [];
  panel.setScreenshots(shots);
  renderVideoCollection(videoId, shots);

  const { setTimelineHighlights } = await import(
    "../player/timelineHighlights"
  );
  setTimelineHighlights(items, {
    shots,
    // Red mark / note pin on progress bar → seek + open Notes
    onClick: (hl) => {
      seekTo(hl.startTime);
      panel.openHighlightsTab();
      panel.flashHighlight(hl.id);
    },
    // Cyan camera pin on progress bar → seek + open Notes (shots list)
    onShotClick: (shot) => {
      seekTo(shot.videoTime);
      panel.openHighlightsTab();
      panel.flashScreenshot(shot.id);
    },
    onAdd: () => {
      void addHighlightAtNow(videoId, panel);
    },
    onCapture: () => {
      void captureFrameNow(videoId, panel);
    },
  });
  timelineReady = true;
}

async function loadHighlightsForVideo(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { loadHighlights } = await import("../zx/highlightsStore");
    const { loadScreenshots } = await import("../zx/screenshotStore");
    const items = await loadHighlights(videoId);
    const shots = await loadScreenshots(videoId);
    if (activeVideoId !== videoId || activePanel !== panel) return;
    sessionScreenshots.set(videoId, shots);
    panel.setScreenshots(shots);
    await paintHighlights(videoId, panel, items);
  } catch (err) {
    console.warn(LOG, "load highlights failed", err);
    panel.setHighlights([]);
    panel.setScreenshots([]);
  }
}

async function addHighlightAtNow(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { getCurrentTime, getDuration } = await import("../player/seekTo");
    const { addHighlightWithMeta, updateHighlight } = await import(
      "../zx/highlightsStore"
    );
    const { showMarkNotePopup } = await import("../ui/captureFx");

    const t = getCurrentTime();
    const dur = getDuration();
    const end = dur > 0 ? Math.min(dur, t + 2.5) : t + 2.5;

    // 1) Place pin immediately so the timeline feels instant
    const created = await addHighlightWithMeta(videoId, {
      startTime: t,
      endTime: end,
      note: "",
    });
    let list = created.list;
    let newest = created.highlight;
    await paintHighlights(videoId, panel, list);

    // 2) Animated popup — optional note (Skip keeps the mark)
    const popup = await showMarkNotePopup({ videoTime: t });
    const noteText = (popup.note || "").trim();
    if (newest?.id && noteText) {
      list = await updateHighlight(videoId, newest.id, { note: noteText });
      newest = list.find((h) => h.id === newest.id) ?? newest;
      await paintHighlights(videoId, panel, list);
    } else {
      // Refresh list in case storage changed while popup was open
      await paintHighlights(videoId, panel, list);
    }

    // 3) Open Notes list + flash the row (note fully visible)
    panel.openHighlightsTab();
    void refreshGuestCounts(panel);
    if (newest?.id) {
      window.setTimeout(() => panel.flashHighlight(newest.id), 80);
    }
    panel.setVaultSyncMessage(
      noteText ? "Mark + note saved locally" : "Mark saved locally"
    );
    await flushSyncToVault(videoId, panel);
    console.info(
      LOG,
      "Highlight saved",
      newest.id,
      "at",
      t.toFixed(1),
      "s",
      noteText ? `note=${noteText.slice(0, 40)}` : "(no note)"
    );
  } catch (err) {
    console.error(LOG, "add highlight failed", err);
    try {
      panel.setVaultSyncMessage(
        err instanceof Error ? `Mark failed: ${err.message}` : "Mark failed",
        true
      );
    } catch {
      /* ignore */
    }
  }
}

async function flagConfusingMoment(videoId: string, panel: SearchPanel): Promise<void> {
  try {
    const { getCurrentTime, getDuration } = await import("../player/seekTo");
    const { addHighlightWithMeta } = await import("../zx/highlightsStore");
    const time = getCurrentTime(); const duration = getDuration();
    const result = await addHighlightWithMeta(videoId, { startTime: time, endTime: duration > 0 ? Math.min(duration, time + 2.5) : time + 2.5, note: "Needs review: ", color: "#91acf8" });
    await paintHighlights(videoId, panel, result.list);
    panel.setVaultSyncMessage("Flag saved locally");
    await flushSyncToVault(videoId, panel);
  } catch (error) { panel.setVaultSyncMessage(error instanceof Error ? error.message : "Could not save flag", true); }
}

async function captureFrameNow(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { captureVideoFrame } = await import("../capture/frameCapture");
    const { playShutterFlash, showCapturePopup } = await import(
      "../ui/captureFx"
    );
    const { newScreenshotId, saveScreenshot } = await import(
      "../zx/screenshotStore"
    );
    const { addHighlight } = await import("../zx/highlightsStore");

    // 1) Flash first (feels instant), capture lighter JPEG for smooth UI
    playShutterFlash();
    const frame = await captureVideoFrame(0.72, 960);
    if (!frame) {
      panel.setVaultSyncMessage("Capture failed (video not ready)", true);
      return;
    }

    // 2) Photo review popup — user adds note (no storage yet)
    const popup = await showCapturePopup({
      dataUrl: frame.dataUrl,
      videoTime: frame.videoTime,
    });

    const shotId = newScreenshotId();
    const note = popup.note || "";
    const shot = {
      id: shotId,
      videoId,
      videoTime: frame.videoTime,
      dataUrl: frame.dataUrl,
      width: frame.width,
      height: frame.height,
      note,
      createdAt: frame.capturedAt,
    };

    // 3) Optimistic UI — open Notes + append card immediately (no full reload)
    if (activeVideoId !== videoId || activePanel !== panel) {
      // Navigated away while the popup was open: still keep the shot
      await saveScreenshot(shot);
      await addHighlight(videoId, {
        startTime: frame.videoTime,
        endTime: frame.videoTime + 2.5,
        note: note || "Frame capture",
        screenshotId: shotId,
        color: "#38bdf8",
      });
      await flushSyncToVault(videoId, panel);
      return;
    }
    panel.openHighlightsTab();
    const prev = sessionScreenshots.get(videoId) ?? [];
    const nextShots = [...prev.filter((s) => s.id !== shotId), shot].sort(
      (a, b) => a.videoTime - b.videoTime
    );
    sessionScreenshots.set(videoId, nextShots);
    panel.appendScreenshot(shot);
    renderVideoCollection(videoId, nextShots);
    window.setTimeout(() => panel.flashScreenshot(shotId), 40);
    panel.setVaultSyncMessage(
      note ? "Screenshot + note saved" : "Screenshot saved to Notes"
    );
    void refreshGuestCounts(panel);

    // 4) Persist off the critical path (IndexedDB + timeline), then auto-sync
    const persist = async () => {
      await saveScreenshot(shot);
      const list = await addHighlight(videoId, {
        startTime: frame.videoTime,
        endTime: frame.videoTime + 2.5,
        note: note || "Frame capture",
        screenshotId: shotId,
        color: "#38bdf8",
      });
      await paintHighlights(videoId, panel, list);
      // Push to cloud + website vault immediately
      await flushSyncToVault(videoId, panel);
    };

    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => {
        void persist().catch((err) =>
          console.error(LOG, "persist screenshot failed", err)
        );
      }, { timeout: 800 });
    } else {
      window.setTimeout(() => {
        void persist().catch((err) =>
          console.error(LOG, "persist screenshot failed", err)
        );
      }, 0);
    }

    console.info(LOG, "Screenshot at", frame.videoTime.toFixed(1), "s");
  } catch (err) {
    console.error(LOG, "screenshot failed", err);
    panel.setVaultSyncMessage(
      err instanceof Error ? err.message : "Screenshot failed",
      true
    );
  }
}

/**
 * Best-effort full YouTube title from the watch page.
 * Never return a bare video id when a real title is available.
 */
function videoTitleFromPage(videoId: string): string {
  const candidates: string[] = [];

  const h1 =
    document.querySelector(
      "h1.ytd-watch-metadata yt-formatted-string"
    )?.textContent ||
    document.querySelector("h1.ytd-watch-metadata")?.textContent ||
    document.querySelector(
      "#title h1 yt-formatted-string"
    )?.textContent ||
    document.querySelector("h1.title")?.textContent;
  if (h1?.trim()) candidates.push(h1.trim());

  const meta = document.querySelector(
    'meta[name="title"], meta[property="og:title"]'
  ) as HTMLMetaElement | null;
  if (meta?.content?.trim()) candidates.push(meta.content.trim());

  if (document.title?.trim()) candidates.push(document.title.trim());

  for (const raw of candidates) {
    const cleaned = cleanYouTubeTitle(raw, videoId);
    if (cleaned) return cleaned;
  }
  return videoId;
}

/** Channel name + URL from the watch page owner renderer. */
function channelFromPage(): { channelTitle?: string; channelUrl?: string } {
  const link =
    (document.querySelector(
      "ytd-video-owner-renderer ytd-channel-name a"
    ) as HTMLAnchorElement | null) ||
    (document.querySelector(
      "#owner #channel-name a"
    ) as HTMLAnchorElement | null) ||
    (document.querySelector(
      "ytd-channel-name a"
    ) as HTMLAnchorElement | null);

  const name =
    link?.textContent?.trim() ||
    document
      .querySelector("ytd-video-owner-renderer ytd-channel-name")
      ?.textContent?.trim() ||
    "";
  const href = link?.href?.trim() || "";
  if (!name) return {};
  return {
    channelTitle: name.replace(/\s+/g, " ").trim(),
    channelUrl: href || undefined,
  };
}

function cleanYouTubeTitle(raw: string, videoId: string): string | null {
  let t = raw.replace(/\s+/g, " ").trim();
  // "Title - YouTube" / "Title • YouTube"
  t = t.replace(/\s*[-–—|•]\s*YouTube\s*$/i, "").trim();
  t = t.replace(/\s+YouTube\s*$/i, "").trim();
  if (!t || t === videoId) return null;
  // Reject if it's basically just the id
  if (/^[A-Za-z0-9_-]{10,12}$/.test(t)) return null;
  if (t.length < 2) return null;
  return t.slice(0, 300);
}

/** Debounced auto-sync to Mongo/R2 → website vault */
function queueAutoSync(
  videoId: string,
  panel: SearchPanel,
  delayMs = 1200
): void {
  void import("../cloud/cloudSync").then(({ scheduleAutoSync }) => {
    scheduleAutoSync(videoId, {
      delayMs,
      getTitle: () => videoTitleFromPage(videoId),
      getChannel: () => channelFromPage(),
      onStatus: (msg, isError) => panel.setVaultSyncMessage(msg, isError),
    });
  });
}

/** Force sync current video (local always kept; queues if vault offline). */
async function flushSyncToVault(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { isPinnedToVault } = await import("../zx/libraryStore");
    if (!(await isPinnedToVault(videoId))) {
      panel.setVaultSyncMessage(
        "On this device · Save, Watch later, or Playlist to keep in vault"
      );
      return;
    }
    const title = videoTitleFromPage(videoId);
    const channel = channelFromPage();
    const { loadHighlights } = await import("../zx/highlightsStore");
    const { loadScreenshots } = await import("../zx/screenshotStore");
    const { syncVideoToCloud } = await import("../cloud/cloudSync");
    const highlights = await loadHighlights(videoId);
    const screenshots = await loadScreenshots(videoId);

    let sourceLinks:
      | Array<{
          id: string;
          url: string;
          label?: string;
          kind?: string;
          source?: string;
          createdAt?: number;
          startTime?: number;
        }>
      | undefined;
    try {
      const { collectPageSources } = await import("../youtube/collectSources");
      const links = collectPageSources(
        videoId,
        sessionSegments.get(videoId)
      );
      if (links.length) sourceLinks = links;
    } catch {
      /* optional */
    }

    panel.setVaultSyncMessage("Saving…");
    const { pageMatchesVideo } = await import("../youtube/collectSources");
    const result = await syncVideoToCloud({
      videoId,
      videoTitle: title,
      channelTitle: channel.channelTitle,
      channelUrl: channel.channelUrl,
      highlights,
      screenshots,
      sourceLinks,
      watched: pageMatchesVideo(videoId),
      durationSec: await currentDurationSec(videoId),
    });
    const warn = Boolean(result.offlineQueued) || !result.ok;
    panel.setVaultSyncMessage(
      result.message ||
        (result.ok ? "Synced to vault" : "Saved on device"),
      warn
    );
    try {
      const { touchCloudSync, touchLocalSave, isBrowserOffline } = await import(
        "../zx/syncMetaStore"
      );
      if (result.ok && !result.offlineQueued) {
        const t = await touchCloudSync(videoId);
        panel.setSyncClock({ lastCloudSyncAt: t, offline: isBrowserOffline() });
      } else {
        const t = await touchLocalSave(videoId);
        panel.setSyncClock({ lastLocalSaveAt: t, offline: true });
      }
    } catch {
      /* ignore */
    }

    // If we just came online, flush any other pending videos too
    if (result.ok && !result.offlineQueued) {
      void import("../cloud/offlineSync").then(({ flushOfflineQueue }) =>
        flushOfflineQueue({
          onStatus: (msg, isError) => panel.setVaultSyncMessage(msg, isError),
          getTitleFor: (id) =>
            id === activeVideoId ? videoTitleFromPage(id) : id,
        })
      );
    }
  } catch (err) {
    try {
      const { isPinnedToVault } = await import("../zx/libraryStore");
      if (!(await isPinnedToVault(videoId))) {
        panel.setVaultSyncMessage(
          "On this device · Save, Watch later, or Playlist to keep in vault"
        );
        return;
      }
      const { enqueueVideoSync } = await import("../cloud/offlineSync");
      const pending = await enqueueVideoSync(videoId, {
        title: videoTitleFromPage(videoId),
      });
      panel.setVaultSyncMessage(
        `Saved on device · will sync when vault is back (${pending} pending)`,
        true
      );
    } catch {
      panel.setVaultSyncMessage(
        err instanceof Error ? err.message : "Vault sync failed",
        true
      );
    }
  }
}

/** After login or manual sync: flush offline queue + all local vault data. */
async function pushAllMarksToVault(panel: SearchPanel): Promise<void> {
  try {
    const handlers = {
      onStatus: (msg: string, isError?: boolean) =>
        panel.setVaultSyncMessage(msg, isError),
      getTitleFor: (id: string) =>
        id === activeVideoId ? videoTitleFromPage(id) : id,
    };

    panel.setVaultSyncMessage("Checking vault connection…");
    const { flushOfflineQueue } = await import("../cloud/offlineSync");
    const offline = await flushOfflineQueue(handlers, {
      includeAllLocal: true,
    });

    if (offline.wasOffline) {
      panel.setVaultSyncMessage(offline.message, true);
      return;
    }

    // Also run full local push for any edge cases
    const { pushAllLocalToCloud } = await import("../cloud/cloudSync");
    const result = await pushAllLocalToCloud(handlers);
    panel.setVaultSyncMessage(
      offline.synced > 0
        ? `${offline.message}${result.videos ? ` · +${result.videos} local` : ""}`
        : result.message,
      !result.ok && offline.pending > 0
    );
  } catch (err) {
    panel.setVaultSyncMessage(
      err instanceof Error ? err.message : "Bulk upload failed",
      true
    );
  }
}

/** Background: when API returns, auto-upload offline queue. */
function ensureOfflineSyncWatcher(panel: SearchPanel): void {
  void import("../cloud/offlineSync").then(({ startOfflineSyncWatcher }) => {
    startOfflineSyncWatcher({
      onStatus: (msg, isError) => {
        // Only surface status if this panel is still active
        if (activePanel === panel) {
          panel.setVaultSyncMessage(msg, isError);
        }
      },
      getTitleFor: (id) =>
        id === activeVideoId ? videoTitleFromPage(id) : id,
    });
  });
  // Bring Studio / other-device changes down while the user is on YouTube
  void import("../cloud/cloudSync").then(({ startVaultPuller }) => {
    startVaultPuller(
      () => {
        const videoId = activeVideoId;
        if (activePanel !== panel || !videoId) return;
        void loadHighlightsForVideo(videoId, panel);
        void refreshLibraryUi(videoId, panel);
      },
      () => currentVideoSnapshot(activeVideoId)
    );
  });
}

/** What the panel shows for one video — used to skip needless repaints. */
async function currentVideoSnapshot(videoId: string | null): Promise<string> {
  if (!videoId) return "";
  try {
    const { loadHighlights } = await import("../zx/highlightsStore");
    const { loadScreenshots } = await import("../zx/screenshotStore");
    const { getLibraryEntry } = await import("../zx/libraryStore");
    const hs = await loadHighlights(videoId);
    const shots = await loadScreenshots(videoId);
    const e = await getLibraryEntry(videoId);
    return JSON.stringify([
      hs.map((h) => [h.id, h.note, h.startTime]),
      shots.map((x) => [x.id, x.note]),
      [e?.saved, e?.watchLater, e?.playlists],
    ]);
  } catch {
    return "";
  }
}

async function refreshLibraryUi(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { getLibraryEntry } = await import("../zx/libraryStore");
    const entry = await getLibraryEntry(videoId);
    panel.setLibraryState({
      saved: Boolean(entry?.saved),
      watchLater: Boolean(entry?.watchLater),
      playlists: entry?.playlists || [],
    });
  } catch {
    panel.setLibraryState({ saved: false, watchLater: false, playlists: [] });
  }
}

async function loadPlaylistsForPanel(panel: SearchPanel): Promise<void> {
  try {
    const { fetchUserPlaylists } = await import("../cloud/cloudSync");
    const res = await fetchUserPlaylists();
    panel.setKnownPlaylists(res.playlists || []);
  } catch {
    panel.setKnownPlaylists([]);
  }
}

async function runLibraryAction(
  videoId: string,
  panel: SearchPanel,
  action:
    | "toggle_save"
    | "toggle_watch_later"
    | "add_playlist"
    | "remove_playlist"
    | "toggle_playlist",
  playlist?: string
): Promise<void> {
  const title = videoTitleFromPage(videoId);
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  panel.setVaultSyncMessage(
    action.includes("playlist") ? "Updating playlist…" : "Saving to library…"
  );
  try {
    const { updateLibraryOnCloud } = await import("../cloud/cloudSync");
    const result = await updateLibraryOnCloud({
      videoId,
      videoTitle: title,
      videoUrl,
      action,
      playlist,
    });
    if (result.ok && result.library) {
      panel.setLibraryState(result.library);
      panel.setVaultSyncMessage(result.message);
      void loadPlaylistsForPanel(panel);
      if (
        result.library.saved ||
        result.library.watchLater ||
        (result.library.playlists && result.library.playlists.length > 0)
      ) {
        await flushSyncToVault(videoId, panel);
      }
    } else if (result.ok) {
      await refreshLibraryUi(videoId, panel);
      panel.setVaultSyncMessage(result.message);
      void loadPlaylistsForPanel(panel);
      await flushSyncToVault(videoId, panel);
    } else {
      panel.setVaultSyncMessage(result.message, true);
      // Local fallback when offline / not signed in
      if (/offline|sign in/i.test(result.message)) {
        const { getLibraryEntry, applyLibraryFlags } = await import(
          "../zx/libraryStore"
        );
        const prev = await getLibraryEntry(videoId);
        if (action === "toggle_watch_later") {
          const on = !prev?.watchLater;
          await applyLibraryFlags(videoId, {
            videoTitle: title,
            videoUrl,
            watchLater: on,
            watchLaterAt: on ? Date.now() : null,
          });
        } else if (action === "toggle_save") {
          const on = !prev?.saved;
          await applyLibraryFlags(videoId, {
            videoTitle: title,
            videoUrl,
            saved: on,
            savedAt: on ? Date.now() : null,
          });
        } else if (
          (action === "add_playlist" ||
            action === "toggle_playlist" ||
            action === "remove_playlist") &&
          playlist
        ) {
          let list = [...(prev?.playlists || [])];
          const key = playlist.toLowerCase();
          const idx = list.findIndex((p) => p.toLowerCase() === key);
          if (action === "remove_playlist") {
            list = list.filter((p) => p.toLowerCase() !== key);
          } else if (action === "toggle_playlist") {
            if (idx >= 0) list.splice(idx, 1);
            else list.push(playlist);
          } else if (idx < 0) {
            list.push(playlist);
          }
          await applyLibraryFlags(videoId, {
            videoTitle: title,
            videoUrl,
            playlists: list,
          });
        }
        await refreshLibraryUi(videoId, panel);
        void loadPlaylistsForPanel(panel);
      }
    }
  } catch (err) {
    panel.setVaultSyncMessage(
      err instanceof Error ? err.message : "Library update failed",
      true
    );
  }
}

/**
 * The player's reported length, but only when the page is actually showing
 * this video — otherwise we'd stamp one video's duration onto another. Returns
 * 0 when unknown; the vault treats 0 as "leave the stored value alone".
 */
async function currentDurationSec(videoId: string): Promise<number> {
  try {
    const { pageMatchesVideo } = await import("../youtube/collectSources");
    if (!pageMatchesVideo(videoId)) return 0;
    const { getDuration } = await import("../player/seekTo");
    return getDuration();
  } catch {
    return 0;
  }
}

async function syncVaultCloud(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  panel.setVaultSyncMessage("Syncing to cloud…");
  try {
    const { syncVideoToCloud } = await import("../cloud/cloudSync");
    const { loadHighlights } = await import("../zx/highlightsStore");
    const { loadScreenshots } = await import("../zx/screenshotStore");
    const { collectPageSources } = await import("../youtube/collectSources");
    const highlights = await loadHighlights(videoId);
    const screenshots = await loadScreenshots(videoId);
    const sourceLinks = collectPageSources(
      videoId,
      sessionSegments.get(videoId)
    );
    const channel = channelFromPage();
    const { pageMatchesVideo } = await import("../youtube/collectSources");
    const result = await syncVideoToCloud({
      videoId,
      videoTitle: videoTitleFromPage(videoId),
      channelTitle: channel.channelTitle,
      channelUrl: channel.channelUrl,
      highlights,
      screenshots,
      sourceLinks: sourceLinks.length ? sourceLinks : undefined,
      watched: pageMatchesVideo(videoId),
      durationSec: await currentDurationSec(videoId),
    });
    panel.setVaultSyncMessage(result.message, !result.ok);
    // Refresh shot badges after sync (cloud URLs may update)
    const shots = await loadScreenshots(videoId);
    sessionScreenshots.set(videoId, shots);
    panel.setScreenshots(shots);
  } catch (err) {
    panel.setVaultSyncMessage(
      err instanceof Error ? err.message : "Sync failed",
      true
    );
  }
}

/**
 * Mount top-right Sync bio control on the YouTube description.
 * Sync only (no copy) — with animated progress state.
 */
async function hydrateLocalVaultUi(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { loadSourceLinks } = await import("../zx/sourceLinksStore");
    const { loadSyncMeta, isBrowserOffline } = await import(
      "../zx/syncMetaStore"
    );
    const local = await loadSourceLinks(videoId);
    if (activeVideoId !== videoId) return;
    if (local.length) {
      panel.setDescriptionLinksAvailable(
        true,
        local.length,
        local.map((l) => ({
          label: l.label,
          kind: l.kind,
          url: l.url,
          source: l.source,
          startTime: l.startTime,
        }))
      );
    }
    const meta = await loadSyncMeta(videoId);
    panel.setSyncClock({
      lastCloudSyncAt: meta.lastCloudSyncAt,
      lastLocalSaveAt: meta.lastLocalSaveAt,
      offline: isBrowserOffline(),
    });
    await refreshLibraryUi(videoId, panel);
    void loadPlaylistsForPanel(panel);
  } catch {
    /* optional */
  }
}

async function persistSourcesForVideo(
  videoId: string,
  links: Array<{
    id: string;
    url: string;
    label: string;
    kind: string;
    source: "description" | "comment" | "cc";
    createdAt: number;
    startTime?: number;
  }>
): Promise<void> {
  if (!videoId || !links.length) return;
  try {
    const { saveSourceLinks } = await import("../zx/sourceLinksStore");
    await saveSourceLinks(videoId, links);
    const { touchLocalSave } = await import("../zx/syncMetaStore");
    await touchLocalSave(videoId);
  } catch {
    /* ignore */
  }
}

async function maybeScanDescriptionLinks(
  videoId: string,
  panel: SearchPanel,
  attempt = 0
): Promise<void> {
  try {
    const { pageMatchesVideo, collectPageSources } = await import(
      "../youtube/collectSources"
    );
    if (!pageMatchesVideo(videoId)) {
      if (attempt < 8) {
        window.setTimeout(() => {
          if (activeVideoId === videoId) {
            void maybeScanDescriptionLinks(videoId, panel, attempt + 1);
          }
        }, 700 + attempt * 400);
      }
      return;
    }

    const {
      extractFullBio,
      mountBioSyncBar,
      removeDescriptionLinksChip,
    } = await import("../youtube/descriptionLinks");
    const bio = extractFullBio();
    const all = collectPageSources(videoId, sessionSegments.get(videoId));
    if (!bio.text.trim() && !bio.markdown.trim() && !all.length) {
      if (attempt < 6) {
        window.setTimeout(() => {
          if (activeVideoId === videoId) {
            void maybeScanDescriptionLinks(videoId, panel, attempt + 1);
          }
        }, 1400 + attempt * 700);
      }
      return;
    }

    const previews = (all.length ? all : bio.links).map((l) => ({
      label: l.label,
      kind: l.kind,
      url: l.url,
      source: l.source,
      startTime: "startTime" in l ? l.startTime : undefined,
    }));
    if (previews.length) {
      panel.setDescriptionLinksAvailable(true, previews.length, previews);
      void persistSourcesForVideo(videoId, all.length ? all : bio.links);
    } else {
      removeDescriptionLinksChip();
    }

    mountBioSyncBar({
      charCount: bio.charCount,
      linkCount: all.length || bio.links.length,
      onSync: () => {
        void saveDescriptionLinksToVault(videoId, panel);
      },
    });
  } catch (err) {
    console.warn(LOG, "bio scan failed", err);
  }
}

/**
 * Sync complete description/bio into the vault (text + hyperlinks + sources).
 * User can edit later in Studio → Bio. No clipboard copy.
 */
async function saveDescriptionLinksToVault(
  videoId: string,
  panel: SearchPanel
): Promise<void> {
  try {
    const { extractFullBio, setBioSyncBarStatus } = await import(
      "../youtube/descriptionLinks"
    );
    const bio = extractFullBio();
    if (!bio.text.trim() && !bio.markdown.trim()) {
      panel.setVaultSyncMessage(
        "Description is empty — open “Show more” and try again",
        true
      );
      setBioSyncBarStatus("error", "Empty");
      return;
    }

    panel.setDescriptionLinksAvailable(
      true,
      Math.max(bio.links.length, 1),
      bio.links.map((l) => ({ label: l.label, kind: l.kind, url: l.url }))
    );
    // Animated syncing state on the bio button
    setBioSyncBarStatus("saving", "Syncing…");
    panel.setVaultSyncMessage(
      `Syncing bio · ${bio.charCount.toLocaleString()} chars` +
        (bio.links.length ? ` · ${bio.links.length} resources` : "") +
        "…"
    );

    const { loadHighlights } = await import("../zx/highlightsStore");
    const { loadScreenshots } = await import("../zx/screenshotStore");
    const { syncVideoToCloud, updateLibraryOnCloud } = await import(
      "../cloud/cloudSync"
    );
    const title = videoTitleFromPage(videoId);
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    await updateLibraryOnCloud({
      videoId,
      videoTitle: title,
      videoUrl,
      action: "save",
    });
    const highlights = await loadHighlights(videoId);
    const screenshots = await loadScreenshots(videoId);
    const channel = channelFromPage();
    const { collectPageSources } = await import("../youtube/collectSources");
    const sourceLinks = collectPageSources(
      videoId,
      sessionSegments.get(videoId)
    );
    const { pageMatchesVideo } = await import("../youtube/collectSources");
    const result = await syncVideoToCloud({
      videoId,
      videoTitle: videoTitleFromPage(videoId),
      channelTitle: channel.channelTitle,
      channelUrl: channel.channelUrl,
      highlights,
      screenshots,
      sourceLinks: sourceLinks.length ? sourceLinks : bio.links,
      bioText: bio.text,
      bioMarkdown: bio.markdown,
      watched: pageMatchesVideo(videoId),
      durationSec: await currentDurationSec(videoId),
    });

    if (result.ok) {
      const n =
        typeof result.sourceLinkCount === "number"
          ? result.sourceLinkCount
          : bio.links.length;
      const msg = result.offlineQueued
        ? `Bio saved on device · will sync when online`
        : n > 0
          ? `Bio synced · ${n} source${n === 1 ? "" : "s"} added`
          : `Bio synced · open Studio to edit`;
      panel.setVaultSyncMessage(msg, Boolean(result.offlineQueued));
      setBioSyncBarStatus("ok", "Synced");
      const { touchCloudSync, touchLocalSave, isBrowserOffline } = await import(
        "../zx/syncMetaStore"
      );
      if (result.offlineQueued) {
        const t = await touchLocalSave(videoId);
        panel.setSyncClock({ lastLocalSaveAt: t, offline: true });
      } else {
        const t = await touchCloudSync(videoId);
        panel.setSyncClock({
          lastCloudSyncAt: t,
          offline: isBrowserOffline(),
        });
      }
      if (sourceLinks.length) void persistSourcesForVideo(videoId, sourceLinks);
    } else {
      panel.setVaultSyncMessage(result.message || "Failed to sync bio", true);
      setBioSyncBarStatus("error", "Failed");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to sync bio";
    panel.setVaultSyncMessage(msg, true);
    try {
      const { setBioSyncBarStatus } = await import(
        "../youtube/descriptionLinks"
      );
      setBioSyncBarStatus("error", "Failed");
    } catch {
      /* ignore */
    }
  }
}

/**
 * Detect a YouTube playlist. Only write to the vault when the user taps
 * “Save YT playlist” (opts.save). Watching a list does not dump it into History.
 */
async function maybeImportYoutubePlaylist(
  panel?: SearchPanel | null,
  opts: { save?: boolean; retry?: boolean } = {}
): Promise<void> {
  try {
    const { captureCurrentPlaylist, isPlaylistPage } = await import(
      "../youtube/playlistCapture"
    );
    if (!isPlaylistPage()) {
      panel?.setYoutubePlaylistAvailable(false);
      return;
    }

    const cap = captureCurrentPlaylist();
    if (!cap || cap.videos.length === 0) {
      panel?.setYoutubePlaylistAvailable(false);
      if (!opts.retry && !opts.save) {
        window.setTimeout(() => {
          void maybeImportYoutubePlaylist(panel, { retry: true });
        }, 1800);
      }
      return;
    }

    panel?.setYoutubePlaylistAvailable(true, cap.playlistName);
    if (!opts.save) return;

    const key = `${cap.playlistId}::${cap.playlistName}`.toLowerCase();
    importedYtPlaylists.add(key);

    panel?.setVaultSyncMessage(
      `Saving playlist “${cap.playlistName}” (${cap.videos.length} videos)…`
    );

    const { importPlaylistToCloud } = await import("../cloud/cloudSync");
    const result = await importPlaylistToCloud({
      playlistName: cap.playlistName,
      playlistId: cap.playlistId,
      videos: cap.videos.map((v) => ({
        videoId: v.videoId,
        videoTitle: v.videoTitle,
        channelTitle: v.channelTitle,
        videoUrl: `https://www.youtube.com/watch?v=${v.videoId}&list=${encodeURIComponent(cap.playlistId)}`,
      })),
    });

    panel?.setVaultSyncMessage(result.message, !result.ok);
    console.info(
      LOG,
      "Playlist import",
      cap.playlistName,
      cap.videos.length,
      result.message
    );

    // Also attach current video to the same playlist explicitly
    const cur = extractVideoId();
    if (cur && panel) {
      void runLibraryAction(cur, panel, "add_playlist", cap.playlistName);
      void loadPlaylistsForPanel(panel);
    }
  } catch (err) {
    console.warn(LOG, "playlist import failed", err);
    panel?.setVaultSyncMessage(
      err instanceof Error ? err.message : "Playlist save failed",
      true
    );
  }
}

/**
 * Load heavy pipeline (transformers.js) only when needed.
 * Vite emits a separate chunk (runIndex.js); CRX marks it web-accessible.
 * Do NOT use @vite-ignore here — that drops the chunk from the build.
 */
async function loadPipeline() {
  return import("../pipeline/runIndex");
}

async function indexVideo(
  videoId: string,
  panel: SearchPanel,
  force = false
): Promise<VideoIndex | null> {
  if (!force && sessionIndex.has(videoId)) {
    const index = sessionIndex.get(videoId)!;
    const segs = sessionSegments.get(videoId);
    if (segs?.length) panel.setTranscript(segs);
    const { topics, source } = await ensureTopics(videoId, index, panel);
    panel.setStatus(readyStatus(index, true, topics, source));
    return index;
  }

  if (!force && indexingJobs.has(videoId)) {
    return indexingJobs.get(videoId)!;
  }

  const job = (async (): Promise<VideoIndex | null> => {
    panel.setStatus({
      kind: "indexing",
      message: "Loading search engine…",
    });

    let pipeline: Awaited<ReturnType<typeof loadPipeline>>;
    try {
      pipeline = await loadPipeline();
    } catch (err) {
      console.error(LOG, "Failed to load pipeline module", err);
      const detail =
        err instanceof Error
          ? err.message.slice(0, 120)
          : typeof err === "string"
            ? err.slice(0, 120)
            : "unknown error";
      panel.setStatus({
        kind: "error",
        message: `Could not load search engine (${detail}). Reload the extension from dist/ and hard-refresh YouTube.`,
      });
      return null;
    }

    try {
      const { index, fromCache, segments } = await pipeline.runEnsureIndex(
        videoId,
        (p) => {
          if (
            p.stage === "ready" ||
            p.stage === "error" ||
            p.stage === "no-captions"
          ) {
            return;
          }
          panel.setStatus({
            kind: "indexing",
            message: p.message,
            ratio: p.ratio,
          });
        },
        force
      );

      sessionIndex.set(videoId, index);
      sessionSegments.set(videoId, segments);
      panel.setTranscript(segments);
      try {
        const { extractSourcesFromCaptions, rememberCcSources } = await import(
          "../youtube/ccSources"
        );
        rememberCcSources(videoId, extractSourcesFromCaptions(segments));
        void maybeScanDescriptionLinks(videoId, panel);
      } catch {
        /* sources are optional */
      }

      // Unlock Search / Live ASAP — topics can finish in the background
      const cachedTopics = !force ? sessionTopics.get(videoId) : undefined;
      panel.setStatus(
        readyStatus(
          index,
          fromCache,
          cachedTopics?.topics ?? [],
          cachedTopics?.source ?? "local"
        )
      );

      if (force) sessionTopics.delete(videoId);
      const { topics, source } = await ensureTopics(videoId, index, panel);
      // Re-apply ready with real topics (does not re-lock search)
      panel.setStatus(readyStatus(index, fromCache, topics, source));
      return index;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(LOG, "Indexing failed:", err);

      if (
        /no captions|no transcript|no usable transcript/i.test(message)
      ) {
        panel.setStatus({
          kind: "no-captions",
          message:
            "YouTube did not publish captions for this video, so search and topics cannot run.",
        });
      } else {
        panel.setStatus({ kind: "error", message });
      }
      return null;
    }
  })();

  indexingJobs.set(videoId, job);
  try {
    return await job;
  } finally {
    indexingJobs.delete(videoId);
  }
}

/** Ignore stale search results if user kept typing. */
let searchSeq = 0;

/**
 * Chat-with-Video RAG turn for the active video.
 */
async function runChat(
  videoId: string,
  text: string,
  panel: SearchPanel
): Promise<void> {
  const q = text.trim();
  if (!q || chatBusy) return;

  let index = sessionIndex.get(videoId) ?? null;
  if (!index) {
    index = await indexVideo(videoId, panel);
    if (!index) {
      panel.setChatError("Index the video first (wait until Ready).");
      return;
    }
  }

  chatBusy = true;
  const history = sessionChat.get(videoId) ?? [];
  const userMsg: ChatMessage = {
    id: newMessageId(),
    role: "user",
    content: q,
    at: Date.now(),
  };
  const nextHistory = [...history, userMsg];
  sessionChat.set(videoId, nextHistory);
  panel.setChatMessages(nextHistory);
  panel.setChatBusy(true, "Retrieving captions…");

  try {
    const pipeline = await loadPipeline();
    const topics = sessionTopics.get(videoId)?.topics ?? [];
    const result = await pipeline.runChatTurn(q, index, {
      history,
      topicHints: topics.map((t) => ({
        label: t.label,
        startTime: t.startTime,
      })),
      onProgress: (msg) => {
        if (activeVideoId !== videoId) return;
        panel.setChatBusy(true, msg);
      },
    });

    if (activeVideoId !== videoId) return;

    const assistant: ChatMessage = {
      id: newMessageId(),
      role: "assistant",
      content: result.answer,
      sources: result.sources,
      usedLlm: result.usedLlm,
      at: Date.now(),
    };
    const finalHist = [...nextHistory, assistant];
    sessionChat.set(videoId, finalHist);
    panel.setChatMessages(finalHist);
    panel.setChatBusy(false);
    console.info(
      LOG,
      `Chat “${q.slice(0, 60)}” · llm=${result.usedLlm} · sources=${result.sources.length}`
    );
  } catch (err) {
    if (activeVideoId !== videoId) return;
    console.error(LOG, "Chat RAG failed:", err);
    panel.setChatBusy(false);
    panel.setChatError(
      err instanceof Error ? err.message : "Chat failed"
    );
    // Keep user message; append error note
    const errMsg: ChatMessage = {
      id: newMessageId(),
      role: "assistant",
      content:
        "Sorry — I couldn’t answer that. Check Settings (API key / model) or try again.",
      usedLlm: false,
      at: Date.now(),
    };
    const finalHist = [...nextHistory, errMsg];
    sessionChat.set(videoId, finalHist);
    panel.setChatMessages(finalHist);
  } finally {
    chatBusy = false;
  }
}

async function runSearch(
  videoId: string,
  query: string,
  panel: SearchPanel,
  mode: QueryMode = "auto"
): Promise<void> {
  const q = query.trim();
  if (!q) {
    const index = sessionIndex.get(videoId);
    if (index) {
      const cached = sessionTopics.get(videoId);
      panel.setStatus(
        readyStatus(
          index,
          true,
          cached?.topics ?? [],
          cached?.source ?? "local"
        )
      );
    }
    return;
  }

  // Don't burn CPU on 1-character queries while typing
  if (q.length < 2) {
    return;
  }

  let index = sessionIndex.get(videoId) ?? null;
  if (!index) {
    index = await indexVideo(videoId, panel);
    if (!index) return;
  }

  const seq = ++searchSeq;
  panel.setStatus({ kind: "searching" });
  const t0 = performance.now();

  try {
    await new Promise<void>((r) => setTimeout(r, 0));
    if (seq !== searchSeq) return;

    const pipeline = await loadPipeline();
    if (seq !== searchSeq) return;

    const forceAsk = mode === "ask";
    const forceSearch = mode === "search";

    if (forceSearch) {
      const results = await pipeline.runSearch(q, index);
      if (seq !== searchSeq) return;
      const ms = Math.round(performance.now() - t0);
      console.info(LOG, `Search “${q}” → ${results.length} hits in ${ms}ms`);
      if (results.length === 0) {
        panel.setStatus({ kind: "no-results", query: q });
      } else {
        panel.setStatus({ kind: "results", results, query: q });
      }
      return;
    }

    const out = await pipeline.runSmartQuery(q, index, { forceAsk });
    if (seq !== searchSeq) return;

    const ms = Math.round(performance.now() - t0);
    if (out.mode === "qa") {
      console.info(LOG, `Ask “${q}” in ${ms}ms · llm=${out.answer.usedLlm}`);
      if (!out.answer.answer && out.results.length === 0) {
        panel.setStatus({ kind: "no-results", query: q });
      } else {
        panel.setStatus({
          kind: "qa",
          answer: out.answer.answer,
          usedLlm: out.answer.usedLlm,
          results: out.results,
          query: q,
        });
      }
      return;
    }

    console.info(LOG, `Search “${q}” → ${out.results.length} hits in ${ms}ms`);
    if (out.results.length === 0) {
      panel.setStatus({ kind: "no-results", query: q });
    } else {
      panel.setStatus({ kind: "results", results: out.results, query: q });
    }
  } catch (err) {
    if (seq !== searchSeq) return;
    console.error(LOG, "Search/Ask failed:", err);
    panel.setStatus({
      kind: "error",
      message: err instanceof Error ? err.message : "Search failed",
    });
  }
}

function mountEmergencyPill(videoId: string, reason: string): void {
  try {
    document.getElementById(ROOT_ID)?.remove();
    injectSearchPanelStyles();

    const wrap = document.createElement("div");
    wrap.id = ROOT_ID;
    wrap.setAttribute("data-video-id", videoId);
    wrap.setAttribute("data-vsa-float", "1");
    wrap.classList.add("is-collapsed");

    const panel = document.createElement("div");
    panel.id = "videosearch-ai-panel";
    panel.classList.add("is-collapsed");

    const bar = document.createElement("div");
    bar.className = "vsa-bar";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vsa-brand";
    btn.title = reason;
    const title = document.createElement("span");
    title.className = "vsa-title";
    title.textContent = "VideoSearch";
    btn.appendChild(title);

    const status = document.createElement("div");
    status.className = "vsa-status";
    status.textContent = reason;

    bar.append(btn, status);
    panel.appendChild(bar);
    wrap.appendChild(panel);
    document.documentElement.appendChild(wrap);
    placeCollapsed(wrap);
    console.warn(LOG, "Emergency pill mounted:", reason);
  } catch (err) {
    console.error(LOG, "Emergency pill failed:", err);
  }
}

/** Keep panel instance so we can detect focus and avoid remounting mid-type. */
let activePanel: SearchPanel | null = null;
let activeVideoId: string | null = null;
let guestClockTimer: number | null = null;
let guestCountTimer: number | null = null;
let guestStartedAt = 0;
let guestCounts = { marks: 0, shots: 0 };

function stopGuestTicker(): void {
  if (guestClockTimer != null) {
    window.clearInterval(guestClockTimer);
    guestClockTimer = null;
  }
  if (guestCountTimer != null) {
    window.clearInterval(guestCountTimer);
    guestCountTimer = null;
  }
}

function paintGuestBanner(panel: SearchPanel): void {
  if (!guestStartedAt) return;
  const { formatElapsed } = requireGuestFormat();
  panel.setGuestBanner({
    clock: formatElapsed(Date.now() - guestStartedAt),
    marks: guestCounts.marks,
    shots: guestCounts.shots,
  });
}

function requireGuestFormat(): { formatElapsed: (ms: number) => string } {
  // Inlined so the clock never waits on a dynamic import mid-tick
  const formatElapsed = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  };
  return { formatElapsed };
}

async function refreshGuestCounts(panel: SearchPanel): Promise<void> {
  try {
    const { countLocalUserData } = await import("../zx/guestSession");
    const c = await countLocalUserData();
    guestCounts = { marks: c.marks, shots: c.shots };
    paintGuestBanner(panel);
  } catch {
    /* ignore */
  }
}

function startGuestTicker(panel: SearchPanel): void {
  stopGuestTicker();
  void (async () => {
    try {
      const { loadCloudSettings } = await import("../settings/cloudSettings");
      const s = await loadCloudSettings();
      if (s.enabled) {
        panel.setGuestBanner(null);
        return;
      }
      const { ensureGuestSession } = await import("../zx/guestSession");
      const g = await ensureGuestSession();
      guestStartedAt = g.startedAt;
      await refreshGuestCounts(panel);
      paintGuestBanner(panel);
      guestClockTimer = window.setInterval(() => paintGuestBanner(panel), 1000);
      guestCountTimer = window.setInterval(() => {
        void refreshGuestCounts(panel);
      }, 8000);
    } catch {
      /* ignore */
    }
  })();
}

if (typeof window !== "undefined" && !(window as Window & { __vsaNetHook?: boolean }).__vsaNetHook) {
  (window as Window & { __vsaNetHook?: boolean }).__vsaNetHook = true;
  const refreshNet = () => {
    if (activePanel && activeVideoId) {
      void hydrateLocalVaultUi(activeVideoId, activePanel);
    }
  };
  window.addEventListener("online", refreshNet);
  window.addEventListener("offline", refreshNet);
}

/** Drop the current panel and stop its loops so the old video's data can be freed. */
function destroyActivePanel(): void {
  try {
    activePanel?.destroy();
  } catch (err) {
    console.warn(LOG, "panel destroy failed", err);
  }
  activePanel = null;
}

function mountPanel(videoId: string): void {
  try {
    const existing = document.getElementById(ROOT_ID);
    if (
      existing?.getAttribute("data-video-id") === videoId &&
      existing.isConnected &&
      activePanel &&
      activeVideoId === videoId
    ) {
      // Never tear down while the user is typing
      if (activePanel.isInputFocused()) return;
      return;
    }

    // Don't destroy a focused panel for a transient DOM blip
    if (
      activePanel?.isInputFocused() &&
      activeVideoId === videoId &&
      existing?.isConnected
    ) {
      return;
    }

    existing?.remove();
    destroyActivePanel();

    injectSearchPanelStyles();

    const wrap = document.createElement("div");
    wrap.id = ROOT_ID;
    wrap.setAttribute("data-video-id", videoId);
    wrap.setAttribute("data-vsa-step", "full");

    const panel = new SearchPanel({
      onSearch: (q, mode) => {
        void runSearch(videoId, q, panel, mode);
      },
      onSeek: (t) => seekTo(t),
      onToggle: (open) => {
        syncPanelPlacement(open);
      },
      onRetry: () => {
        sessionIndex.delete(videoId);
        sessionSegments.delete(videoId);
        sessionTopics.delete(videoId);
        sessionComments.delete(videoId);
        panel.clearTranscript();
        panel.resetComments();
        panel.resetIndexState();
        void indexVideo(videoId, panel, true);
      },
      onTopicClick: (topic) => {
        seekTo(topic.startTime);
        void runSearch(videoId, topic.query, panel, "search");
      },
      onLoadComments: (force) => {
        void loadComments(videoId, panel, Boolean(force));
      },
      onChatSend: (text) => {
        void runChat(videoId, text, panel);
      },
      onChatClear: () => {
        sessionChat.set(videoId, []);
        panel.setChatMessages([]);
        panel.setChatBusy(false);
      },
      onAddHighlight: () => {
        void addHighlightAtNow(videoId, panel);
      },
      onCaptureFrame: () => {
        void captureFrameNow(videoId, panel);
      },
      onFlagConfusion: () => { void flagConfusingMoment(videoId, panel); },
      onSyncCloud: () => {
        void (async () => {
          await flushSyncToVault(videoId, panel);
          await pushAllMarksToVault(panel);
        })();
      },
      onCloudSettingsSaved: () => {
        void (async () => {
          const { offerSaveLocalToCloud } = await import(
            "../zx/guestSession"
          );
          const result = await offerSaveLocalToCloud({
            onStatus: (msg, isError) =>
              panel.setVaultSyncMessage(msg, isError),
          });
          panel.setGuestBanner(null);
          stopGuestTicker();
          await loadHighlightsForVideo(videoId, panel);
          await refreshLibraryUi(videoId, panel);
          if (result === "empty") return;
        })();
      },
      onSaveYoutubePlaylist: () => {
        importedYtPlaylists.clear();
        void maybeImportYoutubePlaylist(panel, { save: true });
      },
      onSaveDescriptionLinks: () => {
        void saveDescriptionLinksToVault(videoId, panel);
      },
      onHighlightSeek: (t) => seekTo(t),
      onHighlightNote: (id, note) => {
        void (async () => {
          const { updateHighlight } = await import(
            "../zx/highlightsStore"
          );
          const list = await updateHighlight(videoId, id, { note });
          await paintHighlights(videoId, panel, list);
          queueAutoSync(videoId, panel, 1400);
        })();
      },
      onDeleteHighlight: (id) => {
        void (async () => {
          const { deleteHighlight } = await import(
            "../zx/highlightsStore"
          );
          const list = await deleteHighlight(videoId, id);
          await paintHighlights(videoId, panel, list);
          // Sync merges by id, so the vault needs an explicit delete
          const { runOrQueueOp } = await import("../cloud/offlineSync");
          void runOrQueueOp({ kind: "delete_mark", videoId, itemId: id });
          queueAutoSync(videoId, panel, 500);
        })();
      },
      onDeleteScreenshot: (id) => {
        void (async () => {
          const { deleteScreenshot, loadScreenshots } = await import(
            "../zx/screenshotStore"
          );
          await deleteScreenshot(id);
          const { runOrQueueOp } = await import("../cloud/offlineSync");
          void runOrQueueOp({ kind: "delete_shot", videoId, itemId: id });
          const shots = await loadScreenshots(videoId);
          sessionScreenshots.set(videoId, shots);
          panel.setScreenshots(shots);
          await paintHighlights(videoId, panel);
          queueAutoSync(videoId, panel, 500);
        })();
      },
      onScreenshotNote: (id, note) => {
        void (async () => {
          const { updateScreenshot, loadScreenshots } = await import(
            "../zx/screenshotStore"
          );
          await updateScreenshot(id, { note });
          const shots = await loadScreenshots(videoId);
          sessionScreenshots.set(videoId, shots);
          panel.setScreenshots(shots);
          await paintHighlights(videoId, panel);
          queueAutoSync(videoId, panel, 1400);
        })();
      },
      onToggleWatchLater: () => {
        void runLibraryAction(videoId, panel, "toggle_watch_later");
      },
      onToggleSave: () => {
        void runLibraryAction(videoId, panel, "toggle_save");
      },
      onAddToPlaylist: (name) => {
        void runLibraryAction(videoId, panel, "add_playlist", name);
      },
      onRemoveFromPlaylist: (name) => {
        void runLibraryAction(videoId, panel, "remove_playlist", name);
      },
      onTogglePlaylist: (name) => {
        void runLibraryAction(videoId, panel, "toggle_playlist", name);
      },
      onRequestPlaylists: () => {
        void loadPlaylistsForPanel(panel);
      },
      onSettingsSaved: () => {
        // Clear topic caches so LLM re-runs with new key
        sessionTopics.delete(videoId);
        void import("../topics/llmTopics").then((m) =>
          m.clearCachedTopics(videoId)
        );
        const index = sessionIndex.get(videoId);
        if (index) {
          void (async () => {
            const { topics, source } = await ensureTopics(
              videoId,
              index,
              panel
            );
            panel.setStatus(readyStatus(index, true, topics, source));
          })();
        }
      },
    });

    // Restore cached mood only for THIS video id
    const mood = sessionComments.get(videoId);
    if (mood && mood.videoId === videoId) {
      panel.setCommentsState({ kind: "ready", report: mood });
    } else {
      panel.resetComments();
    }

    // Restore chat history for this video
    panel.setChatMessages(sessionChat.get(videoId) ?? []);

    // Load local highlights → red marks + inject screenshot/mark on player
    void loadHighlightsForVideo(videoId, panel);
    void refreshLibraryUi(videoId, panel);
    void loadPlaylistsForPanel(panel);
    // Break button next to the time + resume where the user left off
    void import("../player/resumePoint").then((m) =>
      m.startResumeTracking(videoId, {
        getTitle: () => videoTitleFromPage(videoId),
        getChannel: () => channelFromPage(),
      })
    );
    window.setTimeout(() => {
      if (activeVideoId !== videoId) return;
      void (async () => {
        try {
          const { recordWatchToCloud } = await import("../cloud/cloudSync");
          const ch = channelFromPage();
          await recordWatchToCloud({
            videoId,
            videoTitle: videoTitleFromPage(videoId),
            channelTitle: ch.channelTitle,
            channelUrl: ch.channelUrl,
          });
        } catch {
          /* history is best-effort */
        }
      })();
    }, 1200);
    // Offline queue watcher + soft sync of current video
    ensureOfflineSyncWatcher(panel);
    void (async () => {
      try {
        const { getPendingSyncCount, flushOfflineQueue } = await import(
          "../cloud/offlineSync"
        );
        const pending = await getPendingSyncCount();
        if (pending > 0) {
          panel.setVaultSyncMessage(
            `${pending} offline change${pending === 1 ? "" : "s"} · waiting for vault…`,
            true
          );
          await flushOfflineQueue({
            onStatus: (msg, isError) =>
              panel.setVaultSyncMessage(msg, isError),
            getTitleFor: (id) =>
              id === activeVideoId ? videoTitleFromPage(id) : id,
          });
        } else {
          // Keep cloud warm if signed in
          const { loadCloudSettings } = await import(
            "../settings/cloudSettings"
          );
          const s = await loadCloudSettings();
          if (s.enabled && s.apiKey) {
            queueAutoSync(videoId, panel, 1500);
          }
        }
      } catch {
        /* ignore */
      }
    })();
    // Also inject player chrome ASAP (don't wait on IndexedDB)
    void import("../player/timelineHighlights").then((m) => {
      m.setTimelineHighlights(sessionHighlights.get(videoId) ?? [], {
        shots: sessionScreenshots.get(videoId) ?? [],
        onClick: (hl) => {
          seekTo(hl.startTime);
          panel.openHighlightsTab();
          panel.flashHighlight(hl.id);
        },
        onShotClick: (shot) => {
          seekTo(shot.videoTime);
          panel.openHighlightsTab();
          panel.flashScreenshot(shot.id);
        },
        onAdd: () => {
          void addHighlightAtNow(videoId, panel);
        },
        onCapture: () => {
          void captureFrameNow(videoId, panel);
        },
      });
      timelineReady = true;
    });

    activePanel = panel;
    activeVideoId = videoId;
    touchRecentVideo(videoId);
    for (const delay of [500, 1500, 3500]) {
      window.setTimeout(() => renderVideoCollection(videoId, sessionScreenshots.get(videoId) ?? []), delay);
    }

    wrap.appendChild(panel.root);
    wrap.classList.add("is-collapsed");
    panel.root.classList.add("is-collapsed");
    placeCollapsed(wrap);
    window.setTimeout(() => {
      if (document.getElementById(ROOT_ID) === wrap) placeCollapsed(wrap);
    }, 400);
    window.setTimeout(() => {
      if (document.getElementById(ROOT_ID) === wrap) placeCollapsed(wrap);
    }, 1400);

    panel.setStatus({ kind: "indexing", message: "Preparing…" });
    console.info(LOG, "Panel MOUNTED for", videoId);
    startGuestTicker(panel);

    panel.setDescriptionLinksAvailable(false);
    void hydrateLocalVaultUi(videoId, panel);

    void indexVideo(videoId, panel);
    // Detect a YouTube playlist so the user can tap “Save YT playlist”
    window.setTimeout(() => {
      void maybeImportYoutubePlaylist(panel);
    }, 1200);
    // Description Drive/PPT/source links → Save sources chip (bio + Notes)
    window.setTimeout(() => {
      void maybeScanDescriptionLinks(videoId, panel);
    }, 1600);
  } catch (err) {
    console.error(LOG, "mountPanel crashed:", err);
    mountEmergencyPill(
      videoId,
      err instanceof Error ? err.message : "UI failed to mount"
    );
  }
}

function removePanel(force = false): void {
  if (!force && activePanel?.isInputFocused()) return;
  stopGuestTicker();
  removeActionsSlot();
  document.getElementById(COLLECTION_ID)?.remove();
  document.getElementById(ROOT_ID)?.remove();
  destroyActivePanel();
  activeVideoId = null;
  void import("../player/resumePoint").then((m) => m.stopResumeTracking());
  void import("../youtube/descriptionLinks")
    .then((m) => m.removeDescriptionLinksChip())
    .catch(() => undefined);
}

function injectOrUpdate(): void {
  try {
    if (!isWatchPage()) {
      removePanel(true);
      return;
    }
    const videoId = extractVideoId();
    if (!videoId) {
      removePanel(true);
      return;
    }
    // Hard switch when the watch id changes — drop old mood/index UI state
    if (activeVideoId && activeVideoId !== videoId) {
      console.info(LOG, "Video changed", activeVideoId, "→", videoId);
      // Blur fires the note's save handler, which is bound to the old id
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        activePanel?.root.contains(focused)
      ) {
        focused.blur();
      }
      // Cancel in-flight comment jobs for old id by clearing map
      commentJobs.clear();
      void import("../cloud/cloudSync").then(({ cancelAutoSync }) => {
        cancelAutoSync(activeVideoId || undefined);
      });
      if (timelineReady) {
        void import("../player/timelineHighlights").then((m) => {
          m.clearTimelineHighlights();
        });
        timelineReady = false;
      }
      removeActionsSlot();
      document.getElementById(COLLECTION_ID)?.remove();
      document.getElementById(ROOT_ID)?.remove();
      destroyActivePanel();
      activeVideoId = null;
    }
    mountPanel(videoId);
  } catch (err) {
    console.error(LOG, "injectOrUpdate error:", err);
  }
}

let watchersStarted = false;

function rootMissing(): boolean {
  const root = document.getElementById(ROOT_ID);
  return !root || !root.isConnected;
}

/**
 * YouTube swaps videos without a page load, and our root (docked in the
 * header or on <html> when open) usually survives that. The panel's handlers
 * are bound to the id it was mounted for, so a stale root would show the old
 * transcript/notes and save new notes to the old video.
 */
function videoChanged(): boolean {
  const id = extractVideoId();
  if (!id) return false;
  const mounted = document.getElementById(ROOT_ID)?.getAttribute("data-video-id");
  return id !== mounted || (activeVideoId !== null && id !== activeVideoId);
}

function ensureUi(): void {
  if (!isWatchPage()) {
    if (document.getElementById(ROOT_ID)) removePanel(true);
    return;
  }
  if (rootMissing() || videoChanged()) {
    injectOrUpdate();
    return;
  }
  const wrap = document.getElementById(ROOT_ID);
  if (activeVideoId && !document.getElementById(COLLECTION_ID)) {
    renderVideoCollection(activeVideoId, sessionScreenshots.get(activeVideoId) ?? []);
  }
  if (wrap?.classList.contains("is-collapsed")) placeCollapsed(wrap);
}

let shortcutLockUntil = 0;

function fireShortcut(action: HotkeyAction, videoId: string, panel: SearchPanel): void {
  if (action === "mark") void addHighlightAtNow(videoId, panel);
  else void captureFrameNow(videoId, panel);
}

function runWatchShortcut(action: HotkeyAction): boolean {
  if (!isWatchPage()) return false;
  const now = Date.now();
  if (now < shortcutLockUntil) return false;
  shortcutLockUntil = now + 700;
  if (rootMissing() || videoChanged()) injectOrUpdate();
  const videoId = extractVideoId();
  const panel = activePanel;
  if (videoId && panel) {
    fireShortcut(action, videoId, panel);
    return true;
  }
  window.setTimeout(() => {
    const id = extractVideoId();
    if (id && activePanel) fireShortcut(action, id, activePanel);
  }, 80);
  return Boolean(videoId);
}

function startWatchers(): void {
  if (watchersStarted) return;
  watchersStarted = true;

  void import("../youtube/playlistTicks").then((m) => m.startPlaylistTicks());

  let lastUrl = location.href;
  let raf = 0;
  const schedule = (delayMs = 0): void => {
    window.setTimeout(() => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        try {
          ensureUi();
        } catch (err) {
          console.error(LOG, "ensureUi error:", err);
        }
      });
    }, delayMs);
  };

  const onUrlMaybeChanged = (): void => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      schedule(80);
    } else {
      schedule(0);
    }
  };

  try {
    new MutationObserver(() => {
      // YouTube rebuilds watch chrome constantly. Remount if our node vanished;
      // otherwise just keep the collapsed pill aligned.
      if (isWatchPage() && (rootMissing() || (activeVideoId && !document.getElementById(COLLECTION_ID)))) {
        onUrlMaybeChanged();
        return;
      }
      if (location.href !== lastUrl) onUrlMaybeChanged();
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch (err) {
    console.warn(LOG, "MutationObserver failed", err);
  }

  for (const ev of [
    "yt-navigate-finish",
    "yt-navigate-start",
    "yt-page-data-updated",
    "yt-player-updated",
    "popstate",
    "resize",
    "fullscreenchange",
  ] as const) {
    window.addEventListener(ev, () => {
      if (ev === "yt-navigate-finish") lastUrl = location.href;
      schedule(ev.startsWith("yt-") ? 200 : 0);
    });
  }

  window.addEventListener("yt-navigate-finish", () => {
    window.setTimeout(() => {
      void maybeImportYoutubePlaylist(activePanel);
    }, 1500);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule(50);
  });
  document.addEventListener(
    "scroll",
    () => {
      const wrap = document.getElementById(ROOT_ID);
      if (wrap?.classList.contains("is-collapsed")) schedule(0);
    },
    true
  );

  window.addEventListener(
    "keydown",
    (e) => {
      const action = matchWatchHotkey(e);
      if (!action) return;
      if (!runWatchShortcut(action)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );

  // Persistent heartbeat — YouTube can detach our node after the first
  // 30s (the old boot interval used to give up). Never stop on a watch page.
  window.setInterval(() => {
    if (activePanel?.isInputFocused() && !videoChanged()) return;
    try {
      ensureUi();
    } catch (err) {
      console.error(LOG, "heartbeat error:", err);
    }
  }, 1200);

  try {
    chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object") return false;
      const type = (message as { type?: string }).type;
      if (type === "VSA_PING") {
        sendResponse({
          ok: true,
          watch: isWatchPage(),
          videoId: extractVideoId(),
        });
        return true;
      }
      if (type === "VSA_OPEN") {
        try {
          injectOrUpdate();
          activePanel?.setOpen(true);
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return true;
      }
      if (type === "VSA_MARK" || type === "VSA_CAPTURE") {
        const ok = runWatchShortcut(type === "VSA_MARK" ? "mark" : "capture");
        sendResponse({ ok });
        return true;
      }
      return false;
    });
  } catch (err) {
    console.warn(LOG, "onMessage hook failed", err);
  }

  injectOrUpdate();

  // Storage housekeeping when the page is idle (never deletes user data)
  const maintain = () => {
    void import("../zx/videoIndexStore")
      .then((m) => m.maintainVideoIndexes())
      .catch(() => undefined);
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(maintain, { timeout: 10_000 });
  } else {
    window.setTimeout(maintain, 5000);
  }
}

/** CRXJS loader may call this; side-effect boot also runs on import. */
export function onExecute(): void {
  console.info(LOG, "onExecute()");
  startWatchers();
}

// Always boot (covers both CRX loader and direct inject)
try {
  startWatchers();
} catch (err) {
  console.error(LOG, "startWatchers failed:", err);
  try {
    const id = extractVideoId() ?? "unknown";
    mountEmergencyPill(id, "Boot error — open console");
  } catch {
    // ignore
  }
}
