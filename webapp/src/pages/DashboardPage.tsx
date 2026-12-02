import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  Layers,
  CloudDownload,
  GraduationCap,
  PlayCircle,
  Search,
  Sparkles,
} from "lucide-react";
import { StatCards } from "../components/StatCards";
import { VideoCard } from "../components/VideoCard";
import { useSession } from "../store/SessionContext";
import { useVault } from "../store/VaultContext";
import { useEffect, useMemo, useState } from "react";
import { fetchStudyQueue } from "../api/study";
import { formatTime } from "../lib/format";
import { EmptyState } from "../components/EmptyState";
import { SessionLoader } from "../components/SessionLoader";
import { Inbox, Tv } from "lucide-react";
import { buildChannelStats } from "../lib/analytics";
import { continueWatchingRows } from "../lib/vaultSelectors";

export function DashboardPage() {
  const { session } = useSession();
  const { stats, recent, search, loading, error, refresh, rows } = useVault();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ReturnType<typeof search>>([]);
  const nav = useNavigate();
  const name = session?.user.displayName || session?.user.email || "there";
  const topChannels = useMemo(
    () => buildChannelStats(rows).slice(0, 5),
    [rows]
  );
  const [studyLeft, setStudyLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!session) return;
    let live = true;
    fetchStudyQueue(session)
      .then((q) => live && setStudyLeft(q.cards.length))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session]);
  const continueRows = useMemo(
    () => continueWatchingRows(rows).slice(0, 4),
    [rows]
  );

  const runSearch = () => {
    const h = search(q);
    setHits(h);
  };

  return (
    <div className="view view-dashboard">
      <div className="dash-welcome">
        <div>
          <p className="dash-overline">Your personal video workspace</p>
          <h1>Welcome back, {name.split(" ")[0] || name}.</h1>
          <p>Everything you saved, ready when you are.</p>
        </div>
        <Link to="/library" className="dash-library-link">Explore your library <ArrowUpRight size={16} /></Link>
      </div>

      <div className="dash-overview">
        <div className="dash-overview-intro">
          <div className="dash-overview-icon"><Layers size={21} /></div>
          <div><strong>Your vault at a glance</strong><span>A little progress adds up.</span></div>
        </div>
        <StatCards stats={stats} />
      </div>

      <div className="dash-quick-grid">
        <Link to="/library" className="dash-quick-card dash-quick-library">
          <span className="dash-quick-icon"><Layers size={19} /></span>
          <span className="dash-quick-copy"><strong>Your library</strong><small>{stats.videos} saved video{stats.videos === 1 ? "" : "s"} to explore</small></span>
          <ArrowUpRight className="dash-quick-arrow" size={18} />
        </Link>
        <Link to="/notes" className="dash-quick-card dash-quick-notes">
          <span className="dash-quick-icon"><BookOpen size={19} /></span>
          <span className="dash-quick-copy"><strong>Your notes</strong><small>{stats.notes} note{stats.notes === 1 ? "" : "s"} from your videos</small></span>
          <ArrowUpRight className="dash-quick-arrow" size={18} />
        </Link>
        <Link to="/watch-later" className="dash-quick-card dash-quick-later">
          <span className="dash-quick-icon"><Bookmark size={19} /></span>
          <span className="dash-quick-copy"><strong>Watch later</strong><small>{stats.watchLater} video{stats.watchLater === 1 ? "" : "s"} in your queue</small></span>
          <ArrowUpRight className="dash-quick-arrow" size={18} />
        </Link>
      </div>

      {error ? (
        <div className="empty" style={{ marginBottom: 16, borderColor: "rgba(248,113,113,0.4)" }}>
          {error}{" "}
          <button
            type="button"
            className="link-btn"
            onClick={() => void refresh({ force: true })}
          >
            Retry
          </button>
        </div>
      ) : null}

      {continueRows.length > 0 ? (
        <section className="section dash-continue">
          <div className="section-head">
            <h2 className="section-title">
              <PlayCircle size={18} /> Continue watching
            </h2>
            <Link className="link-btn" to="/history">
              History →
            </Link>
          </div>
          <div className="video-grid">
            {continueRows.map((r) => (
              <VideoCard key={r.video_id} row={r} />
            ))}
          </div>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">
            <CloudDownload size={18} /> Recently synced
          </h2>
          <Link className="link-btn" to="/library">
            View all →
          </Link>
        </div>
        {loading && !recent.length ? (
          <SessionLoader
            variant="inline"
            title="Loading vault"
            sub="Syncing recent videos and activity…"
          />
        ) : recent.length ? (
          <div className="video-grid">
            {recent.map((r) => (
              <VideoCard key={r.video_id} row={r} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Inbox}
            title="Vault is empty"
            sub="Mark moments on YouTube with the extension while signed in — they appear here."
          />
        )}
      </section>

      {topChannels.length > 0 ? (
        <section className="section" style={{ marginTop: 22 }}>
          <div className="section-head">
            <h2 className="section-title">
              <Tv size={18} /> Channels you engage with
            </h2>
            <Link className="link-btn" to="/analytics">
              Full analytics →
            </Link>
          </div>
          <div className="dash-channel-strip">
            {topChannels.map((ch, i) => (
              <div key={ch.name} className="dash-channel-card glass-card">
                <span className="dash-channel-rank">#{i + 1}</span>
                <strong title={ch.name}>{ch.name}</strong>
                <span>
                  {ch.videos} video{ch.videos === 1 ? "" : "s"} · {ch.marks}{" "}
                  marks · {ch.shots} shots
                </span>
                <div className="dash-channel-bar">
                  <i
                    style={{
                      width: `${Math.max(
                        8,
                        (ch.score / (topChannels[0]?.score || 1)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div className="dash-split">
        <section className="glass-card pad">
          <div className="card-head">
            <h3>
              <Sparkles size={16} /> AI Search
            </h3>
          </div>
          <div className="search-bar in-card">
            <Search size={16} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && runSearch()}
              placeholder="Search notes, titles, shot captions…"
            />
            <button type="button" id="dashSearchBtn" title="Search" onClick={runSearch}>
              <Search size={16} />
            </button>
          </div>
          <div className="search-results" style={{ marginTop: 12 }}>
            {hits.map((h, i) => (
              <button
                key={`${h.videoId}-${h.kind}-${i}`}
                type="button"
                className="search-result"
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  color: "inherit",
                  cursor: "pointer",
                }}
                onClick={() => nav(`/video/${h.videoId}`)}
              >
                <time>
                  {h.kind === "video"
                    ? "VIDEO"
                    : formatTime(h.time || 0)}{" "}
                  · {h.kind}
                </time>
                <p>{h.snippet}</p>
                <div className="src">{h.title}</div>
              </button>
            ))}
          </div>
        </section>

        <section className="glass-card pad">
          <div className="card-head">
            <h3>
              <Activity size={16} /> Insights
            </h3>
            <Link className="link-btn" to="/analytics">
              Open →
            </Link>
          </div>
          <ul className="insight-list">
            <li>
              <strong>{stats.videos}</strong> videos in vault
            </li>
            <li>
              <strong>{stats.marks}</strong> timeline marks
            </li>
            <li>
              <strong>{stats.shots}</strong> screenshots
            </li>
            <li>
              <strong>{stats.notes}</strong> written notes
            </li>
            <li>
              <strong>{stats.saved}</strong> saved ·{" "}
              <strong>{stats.watchLater}</strong> watch later
            </li>
          </ul>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
            {studyLeft ? (
              <Link className="btn-glow sm" to="/study">
                <GraduationCap size={14} /> Review {studyLeft} card
                {studyLeft === 1 ? "" : "s"} today
              </Link>
            ) : null}
            <Link className={studyLeft ? "btn-notes" : "btn-glow sm"} to="/history">
              <PlayCircle size={14} /> Continue in history
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
