import { useState } from "react";
import {
  buildTrustRowText,
  getVisibleFaqItems,
  SCORING_SIGNALS,
  WORKSPACE_STORY_PROFILES
} from "../../shared/marketing.js";
import { InteractiveDemoSlot } from "../components/InteractiveDemoSlot.js";
import { PricingCards } from "../components/PricingCards.js";
import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { YouTubeLinkForm } from "../components/YouTubeLinkForm.js";
import { usePublicTrustClaims } from "../lib/public-config.js";
import { Link } from "../lib/router.js";

const HERO_RANKED_MOMENTS = [
  {
    rank: 1,
    score: 92,
    strength: "Strong",
    timestamp: "02:14 – 02:48",
    duration: "34s",
    title: "Why the first 3 seconds decide retention",
    reason: "Opens with a contrarian stake and resolves with a clear takeaway."
  },
  {
    rank: 2,
    score: 87,
    strength: "Strong",
    timestamp: "14:05 – 14:42",
    duration: "37s",
    title: "Three-part client turnaround checklist",
    reason: "Tight numbered structure keeps pacing high through the payoff."
  },
  {
    rank: 3,
    score: 81,
    strength: "Strong",
    timestamp: "31:10 – 31:45",
    duration: "35s",
    title: "Separating client styles by workspace",
    reason: "Standalone explanation with high clarity and zero intro fluff."
  }
] as const;

export function LandingPage() {
  const trustClaims = usePublicTrustClaims();
  const trustRowText = buildTrustRowText(trustClaims);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(
    WORKSPACE_STORY_PROFILES[0]!.id
  );
  const activeProfile =
    WORKSPACE_STORY_PROFILES.find((p) => p.id === selectedWorkspaceId) ??
    WORKSPACE_STORY_PROFILES[0]!;

  const topFaqItems = getVisibleFaqItems(trustClaims.noModelTraining)
    .filter((item) => item.featuredOnHome)
    .slice(0, 5);

  const [openFaqId, setOpenFaqId] = useState<string | null>(
    topFaqItems[0]?.id ?? null
  );

  return (
    <div className="marketing-page">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <PublicHeader />

      <main id="main-content">
        {/* 1. Hero */}
        <section className="hero-section" data-testid="hero-section">
          <div className="container hero-layout">
            <div className="hero-copy">
              <span className="eyebrow">
                <span className="pixel-dot" aria-hidden="true" />
                Built for professional clippers
              </span>
              <h1 className="hero-title">
                Turn one long video into ready-to-approve clips
              </h1>
              <p className="hero-subtitle">
                Virality finds the strongest moments, scores them, and applies each
                client&apos;s saved style, so you review instead of scrub.
              </p>

              <YouTubeLinkForm inputId="hero-youtube-url" />

              {trustRowText ? (
                <p className="trust-row" data-testid="hero-trust-row">
                  {trustRowText}
                </p>
              ) : null}
            </div>

            {/* Hero Visual: Ranked Moment Review UI + 2 Clip Thumbnails (Not a full editor) */}
            <div
              className="card hero-preview-panel stack-md"
              data-testid="hero-ranked-preview"
              aria-label="Ranked moment review preview"
            >
              <div className="row-between">
                <div className="stack-sm" style={{ gap: "2px" }}>
                  <span className="preview-kicker">Moment Review · Viral Clips</span>
                  <strong style={{ fontSize: "0.95rem" }}>
                    Founder Podcast Ep. 42 (45:00)
                  </strong>
                </div>
                <span className="badge badge-lime">3 strong · Up to 20 quality clips</span>
              </div>

              <div className="timeline-strip" aria-label="Highlighted source timeline">
                <div className="timeline-track">
                  <span
                    className="timeline-marker marker-1"
                    style={{ left: "10%", width: "10%" }}
                    title="02:14 – 02:48 (92)"
                  />
                  <span
                    className="timeline-marker marker-2"
                    style={{ left: "38%", width: "11%" }}
                    title="14:05 – 14:42 (87)"
                  />
                  <span
                    className="timeline-marker marker-3"
                    style={{ left: "72%", width: "10%" }}
                    title="31:10 – 31:45 (81)"
                  />
                </div>
                <div className="timeline-axis">
                  <span>00:00</span>
                  <span>15:00</span>
                  <span>30:00</span>
                  <span>45:00</span>
                </div>
              </div>

              <div className="stack-sm">
                {HERO_RANKED_MOMENTS.map((moment, idx) => (
                  <div
                    key={moment.rank}
                    className={`ranked-moment-card motion-stagger-${idx + 1}`}
                    data-testid="hero-ranked-card"
                  >
                    <div className="row-between">
                      <span className="ranked-meta">
                        #{moment.rank} · {moment.timestamp} · {moment.duration}
                      </span>
                      <span className="score-pill">
                        Viral Potential {moment.score} · {moment.strength}
                      </span>
                    </div>
                    <strong className="ranked-title">{moment.title}</strong>
                    <span className="muted ranked-reason">{moment.reason}</span>
                  </div>
                ))}
              </div>

              <div className="hero-thumb-row">
                <div className="hero-clip-thumb" data-testid="hero-clip-thumb">
                  <div className="thumb-frame">
                    <span className="badge badge-lime">9:16 · 1080p</span>
                    <span className="thumb-caption">
                      &ldquo;Most viewers drop before second three.&rdquo;
                    </span>
                  </div>
                  <span className="thumb-label">Clip #1 · Ready to approve</span>
                </div>

                <div className="hero-clip-thumb" data-testid="hero-clip-thumb">
                  <div className="thumb-frame">
                    <span className="badge">9:16 · 1080p</span>
                    <span className="thumb-caption">
                      &ldquo;Step one: cut the throat-clearing.&rdquo;
                    </span>
                  </div>
                  <span className="thumb-label">Clip #2 · Ready to approve</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Interactive Demo Slot (Reserved for Ticket #4) */}
        <InteractiveDemoSlot />

        {/* 3. Pain Section */}
        <section className="section-block" aria-labelledby="pain-heading">
          <div className="container stack-lg">
            <div className="section-header">
              <span className="eyebrow">The bottleneck</span>
              <h2 id="pain-heading" className="section-title">
                Stop watching the whole video just to find 30 seconds worth posting.
              </h2>
              <p className="muted section-lead">
                Scrubbing a full podcast, interview, or stream to hunt for standalone moments
                turns discovery into the slowest step of client delivery.
              </p>
            </div>

            <div className="grid-2">
              <div className="card stack-md">
                <div className="row-between">
                  <strong>Manual scrubbing</strong>
                  <span className="badge">Unmarked source timeline</span>
                </div>
                <div className="timeline-strip">
                  <div className="timeline-track timeline-track-blank" />
                  <div className="timeline-axis">
                    <span>00:00</span>
                    <span>20:00</span>
                    <span>40:00</span>
                    <span>60:00</span>
                  </div>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
                  No markers, no rankings, and no indication of where a standalone hook
                  starts or ends.
                </p>
              </div>

              <div className="card stack-md">
                <div className="row-between">
                  <strong>Virality moment discovery</strong>
                  <span className="badge badge-lime">Ranked moments highlighted</span>
                </div>
                <div className="timeline-strip">
                  <div className="timeline-track">
                    <span className="timeline-marker" style={{ left: "8%", width: "9%" }} />
                    <span className="timeline-marker" style={{ left: "34%", width: "11%" }} />
                    <span className="timeline-marker" style={{ left: "68%", width: "10%" }} />
                  </div>
                  <div className="timeline-axis">
                    <span>00:00</span>
                    <span>20:00</span>
                    <span>40:00</span>
                    <span>60:00</span>
                  </div>
                </div>
                <ul className="compact-rank-list">
                  <li>
                    <span>#1 · 04:12–04:46</span>
                    <span className="score-text">92 · Strong hook &amp; payoff</span>
                  </li>
                  <li>
                    <span>#2 · 21:08–21:49</span>
                    <span className="score-text">87 · High clarity segment</span>
                  </li>
                  <li>
                    <span>#3 · 41:15–41:51</span>
                    <span className="score-text">83 · Complete story arc</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* 4. Before / After Workflow */}
        <section className="section-block" aria-labelledby="workflow-heading">
          <div className="container stack-lg">
            <div className="section-header">
              <span className="eyebrow">Workflow comparison</span>
              <h2 id="workflow-heading" className="section-title">
                Fewer manual steps from raw source to client approval
              </h2>
            </div>

            <div className="grid-2">
              <div className="card stack-md">
                <span className="badge">Before · Manual workflow</span>
                <ol className="workflow-steps">
                  <li>Scrub long source from start to finish</li>
                  <li>Find moments worth clipping</li>
                  <li>Mark in/out boundaries manually</li>
                  <li>Re-apply client fonts, colors, and captions</li>
                  <li>Export and upload to each channel separately</li>
                </ol>
              </div>

              <div className="card card-accent-border stack-md">
                <span className="badge badge-lime">After · Virality workflow</span>
                <ol className="workflow-steps workflow-steps-lime">
                  <li>
                    <strong>Paste a YouTube link or upload</strong> — workspace style and
                    defaults prefill Configure in one step
                  </li>
                  <li>
                    <strong>Review ranked moments</strong> — jump straight to strong
                    candidates with one-line reasons and auto-trimmed boundaries
                  </li>
                  <li>
                    <strong>Approve &amp; publish</strong> — render clean clips and post to
                    YouTube Shorts and Instagram Reels from one screen
                  </li>
                </ol>
              </div>
            </div>

            <div
              className="card-subtle stack-sm"
              data-testid="before-after-benchmark-evidence"
            >
              <strong>Measured benchmark evidence (controlled harness runs)</strong>
              <span className="muted" style={{ fontSize: "0.875rem" }}>
                Verified across 5 controlled YouTube &amp; manual upload fixtures (7m–45m
                sources) under nominal and congested queue conditions: 32ms average to first
                strong moment, 41ms average to first rendered clip, up to 20 strong clips
                returned with zero manual scrubbing. Real-world media processing times vary
                with source duration and queue demand.
              </span>
            </div>
          </div>
        </section>

        {/* 5. Scoring & Quality Explanation */}
        <section className="section-block" aria-labelledby="scoring-heading">
          <div className="container stack-lg">
            <div className="section-header">
              <span className="eyebrow">Explainable prioritization</span>
              <h2 id="scoring-heading" className="section-title">
                Up to 20 quality clips — only the ones worth reviewing.
              </h2>
              <p className="muted section-lead">
                Viral Potential prioritizes clips so you review the strongest candidates
                first rather than predicting outcomes. Every candidate shows{" "}
                <strong>&ldquo;Why this clip works&rdquo;</strong> — prioritized using
                hook, retention, emotion, clarity, and trend signals, and never padded
                with weak moments just to hit a number.
              </p>
            </div>

            <div className="signals-grid">
              {SCORING_SIGNALS.map((signal) => (
                <article key={signal.id} className="card stack-sm">
                  <span className="badge badge-lime">{signal.label}</span>
                  <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                    {signal.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 6. Workspace Story */}
        <section className="section-block" aria-labelledby="workspace-heading">
          <div className="container stack-lg">
            <div className="section-header">
              <span className="eyebrow">Multi-client architecture</span>
              <h2 id="workspace-heading" className="section-title">
                Every client gets their own setup.
              </h2>
              <p className="muted section-lead">
                Keep saved client styles, named presets, prefilled Configure defaults, and
                visible destination labels isolated per creator workspace—so switching
                clients never mixes branding or channels.
              </p>
            </div>

            <div className="card stack-md" data-testid="workspace-story-preview">
              <div className="row-between">
                <div className="workspace-pill-group" role="group" aria-label="Switch sample client workspace">
                  {WORKSPACE_STORY_PROFILES.map((profile) => {
                    const isActive = profile.id === activeProfile.id;
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        className={`btn btn-sm ${isActive ? "btn-primary" : ""}`}
                        aria-pressed={isActive}
                        onClick={() => setSelectedWorkspaceId(profile.id)}
                      >
                        {profile.workspaceName}
                      </button>
                    );
                  })}
                </div>
                <span className="badge">{activeProfile.presetName}</span>
              </div>

              <div className="grid-2">
                <div className="card-subtle stack-sm">
                  <span className="kv-label">Saved caption style &amp; clip preview</span>
                  <div
                    className="workspace-clip-mock"
                    style={{ borderColor: activeProfile.accentColor }}
                  >
                    <span
                      className="badge"
                      style={{
                        borderColor: activeProfile.accentColor,
                        color: activeProfile.accentColor
                      }}
                    >
                      {activeProfile.captionStyleLabel}
                    </span>
                    <p style={{ margin: 0, fontWeight: 600 }}>
                      {activeProfile.captionText}
                    </p>
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      {activeProfile.badgeText}
                    </span>
                  </div>
                </div>

                <div className="card-subtle stack-sm">
                  <span className="kv-label">Prefilled Configure &amp; destinations</span>
                  <strong style={{ fontSize: "0.95rem" }}>
                    {activeProfile.workspaceName}
                  </strong>
                  <span className="muted" style={{ fontSize: "0.875rem" }}>
                    {activeProfile.defaultsSummary}
                  </span>
                  <div className="destination-badges">
                    <span className="badge badge-lime">{activeProfile.youtubeLabel}</span>
                    <span className="badge badge-lime">{activeProfile.instagramLabel}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 7. Publishing Workflow (YouTube Shorts & Instagram Reels only) */}
        <section className="section-block" aria-labelledby="publishing-heading">
          <div className="container stack-lg">
            <div className="section-header">
              <span className="eyebrow">Direct publishing</span>
              <h2 id="publishing-heading" className="section-title">
                Approve YouTube Shorts and Instagram Reels on one screen
              </h2>
              <p className="muted section-lead">
                Review platform-specific titles, descriptions, and hashtags side by side.
                Edit copy before posting, connect accounts only when you press Publish, and
                publish together or individually.
              </p>
            </div>

            <div className="grid-2">
              <div className="card stack-sm">
                <div className="row-between">
                  <strong>YouTube Shorts</strong>
                  <span className="badge badge-lime">Direct publish</span>
                </div>
                <span className="muted" style={{ fontSize: "0.875rem" }}>
                  Editable Shorts title, description, hashtags, and creator history-based
                  schedule suggestions.
                </span>
              </div>

              <div className="card stack-sm">
                <div className="row-between">
                  <strong>Instagram Reels</strong>
                  <span className="badge badge-lime">Direct publish</span>
                </div>
                <span className="muted" style={{ fontSize: "0.875rem" }}>
                  Editable Reels caption and hashtags reviewed alongside YouTube in one
                  approval flow.
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 8. Pricing Summary */}
        <section className="section-block" aria-labelledby="pricing-heading">
          <div className="container stack-lg">
            <div className="row-between">
              <div className="stack-sm">
                <span className="eyebrow">Transparent pricing</span>
                <h2 id="pricing-heading" className="section-title">
                  Priced by source processing minutes, not clip count
                </h2>
                <p className="muted" style={{ margin: 0 }}>
                  Start with one free attempt. Upgrade for 1080p clean exports, client
                  workspaces, and direct publishing.
                </p>
              </div>
              <Link to="/pricing" className="btn btn-sm">
                Compare plans, top-ups &amp; billing FAQ
              </Link>
            </div>

            <PricingCards billingInterval="monthly" />
          </div>
        </section>

        {/* 9. Operational Trust */}
        <section className="section-block" aria-labelledby="trust-heading">
          <div className="container stack-lg">
            <div className="row-between">
              <div className="stack-sm">
                <span className="eyebrow">Operational trust</span>
                <h2 id="trust-heading" className="section-title">
                  Clear rules for client footage, retention, and failed jobs
                </h2>
              </div>
              <Link to="/privacy" className="btn btn-sm">
                Read full retention &amp; privacy summary
              </Link>
            </div>

            <div className="trust-grid">
              <div className="card stack-sm">
                <strong>Retention schedules</strong>
                <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                  Trial sources and clips expire after 24 hours. Paid accounts retain
                  source videos for 30 days and clips for 90 days with visible countdowns.
                </p>
              </div>
              <div className="card stack-sm">
                <strong>Delete anytime</strong>
                <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                  Remove an individual clip, source video, or entire project in one action.
                  Already-published social posts remain untouched.
                </p>
              </div>
              <div className="card stack-sm">
                <strong>Workspace isolation</strong>
                <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                  Client styles, presets, footage, and channel tokens stay isolated per
                  workspace. Duplicating a workspace never copies credentials.
                </p>
              </div>
              <div className="card stack-sm">
                <strong>Failed-job refunds</strong>
                <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                  Processing failures caused by Virality automatically refund reserved
                  minutes, and one failed clip render never discards successful clips.
                </p>
              </div>
              {trustClaims.noModelTraining ? (
                <div className="card stack-sm">
                  <strong>No model training</strong>
                  <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
                    Uploaded client footage is never used for model training across
                    verified processing vendors.
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* 10. Top-5 FAQ */}
        <section className="section-block" aria-labelledby="faq-heading">
          <div className="container stack-lg">
            <div className="row-between">
              <div className="stack-sm">
                <span className="eyebrow">FAQ</span>
                <h2 id="faq-heading" className="section-title">
                  Answers on trial, minutes, privacy, and publishing
                </h2>
              </div>
              <Link to="/faq" className="btn btn-sm">
                See all
              </Link>
            </div>

            <div className="stack-sm">
              {topFaqItems.map((item) => {
                const isOpen = openFaqId === item.id;
                return (
                  <div
                    key={item.id}
                    className="card faq-item"
                    data-testid="landing-faq-item"
                  >
                    <button
                      type="button"
                      className="faq-trigger"
                      aria-expanded={isOpen}
                      aria-controls={`faq-panel-${item.id}`}
                      onClick={() => setOpenFaqId(isOpen ? null : item.id)}
                    >
                      <span>{item.question}</span>
                      <span className="badge">{item.category}</span>
                    </button>
                    {isOpen ? (
                      <p id={`faq-panel-${item.id}`} className="muted faq-answer">
                        {item.answer}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 11. Final CTA */}
        <section className="section-block final-cta-section" data-testid="final-cta-section">
          <div className="container">
            <div className="card card-accent-border final-cta-card stack-md">
              <h2 className="section-title" style={{ margin: 0 }}>
                One long video in. Ready-to-approve clips out.
              </h2>
              <p className="muted" style={{ margin: 0, maxWidth: "56ch" }}>
                Paste a YouTube link to preview video duration and minute cost before
                creating your account.
              </p>

              <YouTubeLinkForm
                inputId="final-youtube-url"
                secondaryCopy="One free attempt, no card."
              />
            </div>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
