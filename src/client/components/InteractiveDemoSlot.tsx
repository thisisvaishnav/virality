import { Link } from "../lib/router.js";

/**
 * Dedicated slot immediately below Hero reserved for Ticket #4's interactive
 * preprocessed demo (podcast / interview / stream switcher & score inspector).
 */
export function InteractiveDemoSlot() {
  return (
    <section
      id="interactive-demo"
      className="section-block"
      aria-labelledby="interactive-demo-heading"
      data-testid="interactive-demo-slot"
    >
      <div className="container">
        <div className="card demo-slot-card stack-md">
          <div className="row-between">
            <div className="stack-sm">
              <span className="badge badge-lime">Sample video</span>
              <h2 id="interactive-demo-heading" className="section-title">
                This is what &ldquo;ready-to-approve&rdquo; looks like
              </h2>
              <p className="muted" style={{ margin: 0, maxWidth: "60ch" }}>
                Preprocessed, rights-cleared sample runs (podcast, interview, and stream)
                let you inspect ranked moments, 5-factor score breakdowns, and rendered
                clips without backend compute.
              </p>
            </div>
            <Link to="/signup" className="btn btn-sm">
              Try with your own video
            </Link>
          </div>

          <div className="demo-slot-preview">
            <div className="demo-slot-pill-row" aria-label="Sample video formats">
              <span className="badge badge-lime">Sample video · Podcast</span>
              <span className="badge">Sample video · Interview</span>
              <span className="badge">Sample video · Stream</span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              Select a sample moment to inspect Viral Potential sub-scores and caption-ready
              preview. Full rendering, editing, and publishing stay gated until signup.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
