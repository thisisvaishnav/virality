import { useEffect, useState, type ReactNode } from "react";
import {
  LANDING_DEMO_SAMPLES,
  SCORE_FACTOR_LABELS,
  formatClipClock,
  getActiveCueAtTime,
  getDemoMomentById,
  getDemoSampleById,
  getTimelineMarkerStyle,
  type DemoCaptionCue,
  type DemoMoment
} from "../../shared/fixtures/landing-demo.js";
import { Link } from "../lib/router.js";

function renderCaptionText(cue: DemoCaptionCue): ReactNode {
  if (!cue.highlightPhrase) {
    return cue.text;
  }
  const index = cue.text.indexOf(cue.highlightPhrase);
  if (index === -1) {
    return cue.text;
  }
  const before = cue.text.slice(0, index);
  const after = cue.text.slice(index + cue.highlightPhrase.length);
  return (
    <>
      {before}
      <strong className="demo-caption-highlight">{cue.highlightPhrase}</strong>
      {after}
    </>
  );
}

interface ClipPreviewPlayerProps {
  sampleBadgeLabel: string;
  moment: DemoMoment;
}

function ClipPreviewPlayer({ sampleBadgeLabel, moment }: ClipPreviewPlayerProps) {
  const { clipPreview } = moment;
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    setElapsedSec(0);
    setIsPlaying(false);
  }, [moment.id]);

  useEffect(() => {
    if (!isPlaying) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 0.25;
        if (next >= clipPreview.durationSec) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [isPlaying, clipPreview.durationSec]);

  const activeCue = getActiveCueAtTime(clipPreview.cues, elapsedSec);

  return (
    <div className="demo-preview-column stack-md">
      <div className="row-between">
        <span className="preview-kicker">Rendered clip preview</span>
        <span className="badge badge-lime">
          {clipPreview.aspectRatio} · {clipPreview.resolutionLabel}
        </span>
      </div>

      <div
        className={`demo-player-card demo-backdrop-${clipPreview.backdropTheme}`}
        data-testid="demo-clip-preview"
      >
        <div className="demo-player-stage">
          <div className="demo-vertical-frame">
            <div className="row-between" style={{ width: "100%" }}>
              <span className="badge badge-lime">{sampleBadgeLabel}</span>
              <span className="demo-style-tag">{clipPreview.captionStyleLabel}</span>
            </div>

            <div className="demo-hook-banner">{clipPreview.hookOverlay}</div>

            <div className="demo-speaker-stage">
              <span className="demo-speaker-pill">{clipPreview.speakerLabel}</span>
              <span className="demo-moment-timecode">{moment.timestampLabel}</span>
            </div>

            <div className="demo-caption-box" aria-live="polite">
              <span className="demo-caption-speaker">{activeCue.speaker}:</span>{" "}
              <span>{renderCaptionText(activeCue)}</span>
            </div>
          </div>
        </div>

        <div className="demo-player-controls stack-sm">
          <div className="row-between">
            <div className="demo-player-buttons">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setIsPlaying((prev) => !prev)}
              >
                {isPlaying ? "Pause preview" : "Play preview"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setIsPlaying(false);
                  setElapsedSec(0);
                }}
              >
                Restart
              </button>
            </div>
            <span className="ranked-meta">
              {formatClipClock(elapsedSec)} / {formatClipClock(clipPreview.durationSec)}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={clipPreview.durationSec}
            step={1}
            value={Math.min(clipPreview.durationSec, Math.floor(elapsedSec))}
            onChange={(event) => {
              setIsPlaying(false);
              setElapsedSec(Number(event.target.value));
            }}
            aria-label="Clip preview scrubber"
            className="demo-scrubber"
          />

          <div className="demo-cue-pills" aria-label="Jump to caption cue">
            {clipPreview.cues.map((cue, index) => (
              <button
                key={cue.id}
                type="button"
                className={`demo-cue-pill ${activeCue.id === cue.id ? "is-active" : ""}`}
                onClick={() => {
                  setIsPlaying(false);
                  setElapsedSec(cue.startOffsetSec);
                }}
              >
                Cue {index + 1} · {formatClipClock(cue.startOffsetSec)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="demo-gated-box stack-sm" data-testid="demo-gated-actions">
        <div className="row-between">
          <strong style={{ fontSize: "0.875rem" }}>Ready to render, edit, or publish?</strong>
          <span className="badge">Signup required</span>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
          Inspecting sample moments and previews uses zero backend compute. Full rendering,
          editing, and publishing unlock after free signup.
        </p>
        <div className="demo-gated-buttons">
          <Link to="/signup?intent=render" className="btn btn-sm btn-primary">
            Render full clip
          </Link>
          <Link to="/signup?intent=edit" className="btn btn-sm">
            Edit clip
          </Link>
          <Link to="/signup?intent=publish" className="btn btn-sm">
            Publish to Shorts &amp; Reels
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Interactive preprocessed landing-page demo immediately below the Hero.
 * Lets visitors switch across Podcast, Interview, and Stream samples, inspect
 * ranked moments, 5-factor Viral Potential breakdowns, and preview clips with
 * zero backend compute.
 */
export function InteractiveDemoSlot() {
  const [selectedSampleId, setSelectedSampleId] = useState<string>(
    LANDING_DEMO_SAMPLES[0]!.id
  );
  const activeSample = getDemoSampleById(selectedSampleId);

  const [selectedMomentId, setSelectedMomentId] = useState<string | null>(
    activeSample.moments[0]!.id
  );
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  const activeMoment = getDemoMomentById(activeSample, selectedMomentId);

  const handleSelectSample = (sampleId: string) => {
    const nextSample = getDemoSampleById(sampleId);
    setSelectedSampleId(nextSample.id);
    setSelectedMomentId(nextSample.moments[0]!.id);
    setBreakdownOpen(false);
  };

  const handleSelectMoment = (momentId: string) => {
    setSelectedMomentId(momentId);
    setBreakdownOpen(true);
  };

  return (
    <section
      id="interactive-demo"
      className="section-block"
      aria-labelledby="interactive-demo-heading"
      data-testid="interactive-demo-slot"
    >
      <div className="container">
        <div className="card demo-interactive-card stack-lg">
          <div className="row-between">
            <div className="stack-sm">
              <div className="demo-badge-row">
                <span className="badge badge-lime">Sample video</span>
                <span className="badge">{activeSample.rightsNotice}</span>
              </div>
              <h2 id="interactive-demo-heading" className="section-title">
                This is what &ldquo;ready-to-approve&rdquo; looks like
              </h2>
              <p className="muted" style={{ margin: 0, maxWidth: "62ch" }}>
                Switch across preprocessed podcast, interview, and stream samples. Click any
                discovered moment to inspect its 5-factor breakdown and preview the vertical clip
                with zero backend compute.
              </p>
            </div>
            <Link to="/signup" className="btn btn-sm">
              Try with your own video
            </Link>
          </div>

          <div
            className="demo-sample-tabs"
            role="tablist"
            aria-label="Sample video formats"
          >
            {LANDING_DEMO_SAMPLES.map((sample) => {
              const isActive = sample.id === activeSample.id;
              return (
                <button
                  key={sample.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`btn btn-sm ${isActive ? "btn-primary" : ""}`}
                  onClick={() => handleSelectSample(sample.id)}
                >
                  {sample.sampleBadgeLabel}
                </button>
              );
            })}
          </div>

          <div className="demo-source-bar">
            <div className="stack-sm" style={{ gap: "4px" }}>
              <div className="demo-badge-row">
                <span className="badge badge-lime">{activeSample.sampleBadgeLabel}</span>
                <span className="ranked-meta">{activeSample.workspaceContext}</span>
              </div>
              <strong style={{ fontSize: "1.05rem" }}>{activeSample.title}</strong>
            </div>
            <span className="badge">
              Duration {activeSample.durationLabel} · {activeSample.moments.length} strong
              moments
            </span>
          </div>

          <div className="timeline-strip" aria-label="Sample video moment timeline">
            <div className="timeline-track demo-timeline-track">
              {activeSample.moments.map((moment) => {
                const { leftPct, widthPct } = getTimelineMarkerStyle(
                  moment,
                  activeSample.durationSec
                );
                const isSelected = moment.id === activeMoment.id;
                return (
                  <button
                    key={moment.id}
                    type="button"
                    className={`demo-timeline-marker ${isSelected ? "is-active" : ""}`}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    aria-label={`Timeline marker #${moment.rank}: ${moment.title} (${moment.timestampLabel})`}
                    aria-pressed={isSelected}
                    title={`#${moment.rank} · ${moment.timestampLabel} (${moment.overallScore})`}
                    onClick={() => handleSelectMoment(moment.id)}
                  >
                    <span className="demo-marker-rank">#{moment.rank}</span>
                  </button>
                );
              })}
            </div>
            <div className="timeline-axis">
              <span>0:00</span>
              <span>Click any marker to inspect</span>
              <span>{activeSample.durationLabel}</span>
            </div>
          </div>

          <div className="demo-workspace-grid">
            <div className="stack-md">
              <div className="row-between">
                <span className="preview-kicker">Ranked moments</span>
                <span className="badge">Up to 20 quality clips</span>
              </div>

              <div className="stack-sm">
                {activeSample.moments.map((moment) => {
                  const isSelected = moment.id === activeMoment.id;
                  return (
                    <button
                      key={moment.id}
                      type="button"
                      aria-pressed={isSelected}
                      className={`demo-moment-btn ${isSelected ? "is-selected" : ""}`}
                      onClick={() => handleSelectMoment(moment.id)}
                    >
                      <div className="row-between" style={{ width: "100%" }}>
                        <span className="ranked-meta">
                          #{moment.rank} · {moment.timestampLabel} ·{" "}
                          {moment.predictedLengthLabel}
                        </span>
                        <span className="score-pill">
                          Viral Potential {moment.overallScore} · {moment.strengthLabel}
                        </span>
                      </div>
                      <strong className="ranked-title">{moment.title}</strong>
                      <span className="muted ranked-reason">{moment.summary}</span>
                      <span className="demo-one-line-reason">{moment.oneLineReason}</span>
                    </button>
                  );
                })}
              </div>

              <div className="demo-breakdown-wrapper">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-expanded={breakdownOpen}
                  aria-controls="demo-score-breakdown-panel"
                  onClick={() => setBreakdownOpen((prev) => !prev)}
                >
                  {breakdownOpen
                    ? "Hide 5-factor score breakdown"
                    : "Inspect 5-factor score breakdown"}
                </button>

                {breakdownOpen ? (
                  <div
                    id="demo-score-breakdown-panel"
                    className="demo-breakdown-panel stack-sm"
                    data-testid="demo-score-breakdown"
                  >
                    <div className="row-between">
                      <strong>Why this clip works</strong>
                      <span className="score-pill">
                        Overall {activeMoment.overallScore} / 100
                      </span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                      {activeMoment.whyThisClipWorks}
                    </p>

                    <div className="demo-factors-list">
                      {SCORE_FACTOR_LABELS.map((factor) => {
                        const value = activeMoment.subScores[factor.key];
                        return (
                          <div key={factor.key} className="demo-factor-row">
                            <div className="row-between">
                              <span className="demo-factor-label">{factor.label}</span>
                              <span className="ranked-meta">{value}</span>
                            </div>
                            <div className="demo-factor-track" aria-hidden="true">
                              <div
                                className="demo-factor-fill"
                                style={{ width: `${value}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <p className="muted" style={{ margin: 0, fontSize: "0.75rem" }}>
                      Prioritized using hook, retention, emotion, clarity, and trend signals.
                    </p>
                  </div>
                ) : null}
              </div>
            </div>

            <ClipPreviewPlayer
              sampleBadgeLabel={activeSample.sampleBadgeLabel}
              moment={activeMoment}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
