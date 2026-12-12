import { useState } from "react";
import podcastVideo from "../assets/dashboard-samples/podcast.mp4";
import podcastPoster from "../assets/dashboard-samples/podcast.webp";
import interviewVideo from "../assets/dashboard-samples/interview.mp4";
import interviewPoster from "../assets/dashboard-samples/interview.webp";
import streamVideo from "../assets/dashboard-samples/stream.mp4";
import streamPoster from "../assets/dashboard-samples/stream.webp";
import { Icon } from "./ui/index.js";
import "./dashboard-sample-clips.css";

const SAMPLES = [
  {
    id: "podcast", label: "Podcast", title: "The cold open",
    video: podcastVideo, poster: podcastPoster,
    description: "Drop the preamble. Lead with the sharpest line in the episode."
  },
  {
    id: "interview", label: "Interview", title: "The turning point",
    video: interviewVideo, poster: interviewPoster,
    description: "Keep the key answer. One concrete choice makes a better hook."
  },
  {
    id: "stream", label: "Livestream", title: "The live fix",
    video: streamVideo, poster: streamPoster,
    description: "Show the change. Start with the bug and end on the working UI."
  }
] as const;

export function DashboardSampleClips() {
  const [loadedSamples, setLoadedSamples] = useState(() => new Set<string>());
  return (
    <section className="sv-home-samples" id="dashboard-samples" aria-labelledby="dashboard-samples-title">
      <div className="sv-home-sample-heading">
        <div>
          <p>EXPLORE THE OUTPUT</p>
          <h2 id="dashboard-samples-title">Sample clips</h2>
        </div>
        <span>Original demos · No minutes used</span>
      </div>
      <div className="sv-home-sample-grid">
        {SAMPLES.map((sample) => (
          <details
            className="sv-home-sample"
            key={sample.id}
            name="dashboard-sample-clips"
            onToggle={(event) => {
              if (event.currentTarget.open) {
                setLoadedSamples((current) => current.has(sample.id) ? current : new Set([...current, sample.id]));
              } else {
                event.currentTarget.querySelector("video")?.pause();
              }
            }}
          >
            <summary aria-controls={`dashboard-sample-${sample.id}`}>
              <div className="sv-home-sample-thumbnail">
                <img src={sample.poster} alt="" loading="lazy" width={360} height={640} />
                <span className="sv-home-sample-kind">{sample.label}</span>
                <span className="sv-home-sample-play" aria-hidden="true"><Icon name="play_arrow" size={22} /></span>
                <span className="sv-home-sample-duration">0:06</span>
              </div>
              <div className="sv-home-sample-caption">
                <strong>{sample.title}</strong>
                <span>Vertical · 9:16</span>
              </div>
            </summary>
            <div id={`dashboard-sample-${sample.id}`} className="sv-home-sample-detail">
              {loadedSamples.has(sample.id) ? <video controls playsInline preload="none" poster={sample.poster} width={360} height={640}
                aria-label={`${sample.title}, silent sample clip`}>
                <source src={sample.video} type="video/mp4" />
              </video> : null}
              <p>{sample.description}</p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
