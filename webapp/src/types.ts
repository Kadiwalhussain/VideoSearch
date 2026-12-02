export interface VaultUser {
  userId: string;
  email: string;
  displayName?: string;
  videoCount?: number;
  highlightCount?: number;
  screenshotCount?: number;
}

export interface Highlight {
  id: string;
  videoId?: string;
  startTime: number;
  endTime?: number;
  note?: string;
  color?: string;
  screenshotId?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface Screenshot {
  id: string;
  videoTime: number;
  note?: string;
  width?: number;
  height?: number;
  createdAt?: number;
  imageUrl?: string;
  dataUrl?: string;
  r2Key?: string;
  hasImage?: boolean;
}

export interface SourceLink {
  id: string;
  url: string;
  label?: string;
  kind?: string;
  source?: string;
  startTime?: number | null;
  createdAt?: number | null;
}

export interface StudyLink { id: string; url: string; label: string; note?: string; createdAt?: number }

export interface VaultPayload {
  videoId: string;
  videoTitle?: string;
  videoUrl?: string;
  /** YouTube channel name when known */
  channelTitle?: string;
  channelUrl?: string;
  highlights?: Highlight[];
  screenshots?: Screenshot[];
  /** Description bio links (Drive, PPT, docs, sources) */
  sourceLinks?: SourceLink[];
  studyLinks?: StudyLink[];
  /** Full YouTube description (plain text) */
  bioText?: string;
  /** Full bio with hyperlinks as markdown [label](url) */
  bioMarkdown?: string;
  /** ms epoch when bio was last synced/edited */
  bioSyncedAt?: number | null;
  saved?: boolean;
  savedAt?: number | null;
  watchLater?: boolean;
  watchLaterAt?: number | null;
  /** Day the user planned to watch this (start-of-day ms). null = unscheduled */
  scheduledFor?: number | null;
  /** When the plan was made (ms) */
  scheduledAt?: number | null;
  /** Last time the "did you watch this?" prompt was answered/snoozed (ms) */
  watchAskedAt?: number | null;
  playlists?: string[];
  /** User ticked this video as watched (YouTube playlist tick or Studio) */
  completed?: boolean;
  completedAt?: number | null;
  /** Server activity time (ms epoch) — vault mutation, not a watch */
  updatedAt?: number | null;
  /** Last time the user actually watched this video (ms epoch) */
  lastViewedAt?: number | null;
  /** When the video first entered the vault (ms epoch) */
  createdAt?: number | null;
  /** Video length in seconds (from the extension's player) */
  durationSec?: number;
  /** Where the user left off; kind "break" = pressed Take a break */
  progress?: ResumeProgress | null;
}

export interface ResumeProgress {
  position: number;
  duration: number;
  kind: "break" | "auto";
  updatedAt: number;
}

export interface ChannelStat {
  name: string;
  url?: string;
  videos: number;
  marks: number;
  shots: number;
  notes: number;
  /** Rough engaged minutes from mark/shot timeline span */
  minutes: number;
  score: number;
  sampleVideoId?: string;
}

export interface VaultRow {
  video_id: string;
  updated_at: string;
  /** When the video first entered the vault */
  created_at?: string;
  payload: VaultPayload;
}

export interface LibraryState {
  saved: boolean;
  savedAt: number | null;
  watchLater: boolean;
  watchLaterAt: number | null;
  playlists: string[];
  completed?: boolean;
  completedAt?: number | null;
  scheduledFor?: number | null;
  scheduledAt?: number | null;
  watchAskedAt?: number | null;
}

export type LibraryAction =
  | "save"
  | "unsave"
  | "toggle_save"
  | "watch_later"
  | "unwatch_later"
  | "toggle_watch_later"
  | "add_playlist"
  | "remove_playlist"
  | "toggle_playlist"
  | "complete"
  | "uncomplete"
  | "toggle_complete"
  | "schedule"
  | "unschedule"
  | "snooze_check";

export interface Session {
  url: string;
  token: string;
  user: VaultUser;
}

export interface VaultStats {
  videos: number;
  marks: number;
  shots: number;
  notes: number;
  watchLater: number;
  saved: number;
}

export interface SearchHit {
  kind: "video" | "mark" | "shot";
  videoId: string;
  title: string;
  snippet: string;
  time?: number;
  score: number;
}

export interface NoteItem {
  highlight: Highlight;
  videoId: string;
  title: string;
  videoUrl: string;
}

export interface ShotItem {
  shot: Screenshot;
  videoId: string;
  title: string;
  videoUrl: string;
}

export interface PlaylistGroup {
  name: string;
  rows: VaultRow[];
}
