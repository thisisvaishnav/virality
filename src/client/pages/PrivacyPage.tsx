import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { usePublicTrustClaims } from "../lib/public-config.js";
import { Link } from "../lib/router.js";

export function PrivacyPage() {
  const trustClaims = usePublicTrustClaims();

  return (
    <div className="marketing-page">
      <PublicHeader />

      <main className="container stack-lg" style={{ paddingBlock: "48px 72px" }}>
        <div className="row-between">
          <div className="stack-sm">
            <span className="eyebrow">Privacy &amp; operational policy</span>
            <h1 style={{ margin: 0, fontSize: "clamp(2rem, 4vw, 2.75rem)" }}>
              Client footage handling, retention, and deletion
            </h1>
            <p className="muted" style={{ margin: 0, maxWidth: "62ch" }}>
              Operational rules for how Virality stores, isolates, retains, and deletes
              creator sources, transcripts, and rendered clips.
            </p>
          </div>
          <Link to="/signup" className="btn btn-primary btn-sm">
            Start free attempt
          </Link>
        </div>

        <div className="grid-2">
          <section className="card stack-sm" data-testid="privacy-retention-section">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Retention windows</h2>
            <ul className="pricing-specs">
              <li>
                <strong>Free trial:</strong> Sources and generated clips expire after{" "}
                <strong>24 hours</strong>.
              </li>
              <li>
                <strong>Paid plans (Pro &amp; Agency):</strong> Source videos are retained
                for <strong>30 days</strong> for non-destructive reruns; rendered clips are
                retained for <strong>90 days</strong> with visible countdowns in your
                dashboard, project review, and approval board.
              </li>
            </ul>
          </section>

          <section className="card stack-sm" data-testid="privacy-deletion-section">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Deletion guarantees</h2>
            <ul className="pricing-specs">
              <li>
                Delete an individual clip, source video, or entire project at any time with
                explicit impact confirmation.
              </li>
              <li>
                Project deletion wipes source assets, cached transcripts, candidate
                moments, rendered clips and captions, and unpublished draft or scheduled
                publishing copy inside Virality.
              </li>
              <li>
                Deleting a Virality clip, source, or project never modifies or removes
                posts already published on YouTube Shorts or Instagram Reels.
              </li>
            </ul>
          </section>

          <section className="card stack-sm" data-testid="privacy-workspace-section">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
              Workspace isolation &amp; credentials
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
              Each client workspace keeps source footage, styles, presets, and social
              destination connections separate. Duplicating a workspace copies style and
              Configure defaults only—never OAuth tokens, credentials, or project history.
            </p>
          </section>

          <section className="card stack-sm" data-testid="privacy-training-section">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                Model training &amp; failed-job refunds
              </h2>
              <span
                className={`badge ${trustClaims.noModelTraining ? "badge-lime" : "badge-warn"}`}
                data-testid="privacy-training-status"
              >
                {trustClaims.noModelTraining
                  ? "Vendor-verified: No training"
                  : "Verification pending"}
              </span>
            </div>
            <p
              className="muted"
              data-testid="privacy-training-claim"
              style={{ margin: 0, fontSize: "0.9375rem" }}
            >
              {trustClaims.noModelTraining
                ? "Never used for model training: uploaded client footage and transcripts are processed strictly to deliver your clips across verified vendors."
                : "No-training guarantees are published only when every vendor in the active processing chain is confirmed."}
            </p>
            <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
              Processing failures caused by Virality automatically refund reserved
              minutes, and partial clip render failures preserve completed clips.
            </p>
          </section>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
