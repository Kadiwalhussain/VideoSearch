import { Camera, ExternalLink, Highlighter, Play, Search, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

export function ExtensionPage() {
  return (
    <div className="view extension-hub">
      <header className="extension-hero">
        <div>
          <span className="extension-kicker">VideoSearch for Chrome</span>
          <h1>Make every video<br />worth coming back to.</h1>
          <p>Save the moments, ideas, and frames that matter while you watch. Find them later in your Studio.</p>
          <div className="extension-hero-actions"><a href="https://www.youtube.com/" target="_blank" rel="noopener noreferrer" className="btn-glow"><Play size={15} /> Open YouTube <ExternalLink size={14} /></a><Link to="/library" className="btn-notes">Explore your library</Link></div>
        </div>
        <div className="extension-image-hero">
          <img src={`${import.meta.env.BASE_URL}extension-learning.png`} alt="Illustration of a learner watching a video and taking notes" />
        </div>
      </header>
      <section className="extension-section">
        <div className="extension-section-heading"><h2>Capture as you watch</h2><p>Keep your focus on the video. Your library takes care of the rest.</p></div>
        <div className="extension-features">
          <article><span><Highlighter size={19} /></span><h3>Mark a moment</h3><p>Pin a timestamp and add a note in your own words.</p></article>
          <article><span><Camera size={19} /></span><h3>Keep the frame</h3><p>Capture a slide or diagram and add context for later.</p></article>
          <article><span><Search size={19} /></span><h3>Find it again</h3><p>Search captions on YouTube and revisit saved notes in Studio.</p></article>
        </div>
      </section>
      <section className="extension-review-story">
        <img src={`${import.meta.env.BASE_URL}extension-review.png`} alt="Illustration of a video lesson with saved visual references and a notebook" loading="lazy" />
        <div><span className="extension-kicker">From watching to remembering</span><h2>Keep the details close.</h2><p>Mark a useful moment, capture a frame, and come back to your notes when it is time to review.</p><Link className="btn-notes" to="/study">Explore Study</Link></div>
      </section>
      <section className="extension-get-started glass-card pad">
        <div><Sparkles size={19} /><h2>Ready when you are</h2><p>Use the same account in the extension and Studio to sync your notes and captures.</p></div>
        <ol><li><strong>Install the extension</strong><span>In Chrome, open <code>chrome://extensions</code>, enable Developer mode, and load the project’s <code>dist/</code> folder.</span></li><li><strong>Open a YouTube video</strong><span>Sign in to your VideoSearch account from the extension.</span></li><li><strong>Save your first moment</strong><span>Use the mark or camera control on the player. Your saved items appear in Studio after syncing.</span></li></ol>
      </section>
    </div>
  );
}
