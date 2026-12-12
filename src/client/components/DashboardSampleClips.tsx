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
    duration: "0:04", medium: "Stock footage",
    video: podcastVideo, poster: podcastPoster,
    description: "Start with the hook. Cut the warm-up."
  },
  {
    id: "interview", label: "Interview", title: "The turning point",
    duration: "0:06", medium: "Motion graphic",
    video: interviewVideo, poster: interviewPoster,
    description: "Keep the key answer. Give it context."
  },
  {
    id: "stream", label: "Livestream", title: "The live fix",
    duration: "0:06", medium: "Motion graphic",
    video: streamVideo, poster: streamPoster,
    description: "Show the bug. End on the fix."
  }
] as const;

export function DashboardSampleClips() {
  return (
    <section className="sv-home-samples" id="dashboard-samples" aria-labelledby="dashboard-samples-title">
      <div className="sv-home-sample-heading">
        <div>
          <p>EXPLORE THE OUTPUT</p>
          <h2 id="dashboard-samples-title">Sample clips</h2>
        </div>
        <span>Playable examples · No minutes used</span>
      </div>
      <div className="sv-home-sample-grid">
        {SAMPLES.map((sample) => (
          <details
            className="sv-home-sample"
            key={sample.id}
            name="dashboard-sample-clips"
            onToggle={(event) => {
              if (!event.currentTarget.open) event.currentTarget.querySelector("video")?.pause();
            }}
          >
            <summary aria-controls={`dashboard-sample-${sample.id}`}>
              <div className="sv-home-sample-thumbnail">
                <img src={sample.poster} alt="" loading="lazy" width={360} height={640} />
                <span className="sv-home-sample-kind">{sample.label}</span>
                <span className="sv-home-sample-play" aria-hidden="true"><Icon name="play_arrow" size={22} /></span>
                <span className="sv-home-sample-duration">{sample.duration}</span>
              </div>
              <div className="sv-home-sample-caption">
                <strong>{sample.title}</strong>
                <span>{sample.medium} · 9:16</span>
              </div>
            </summary>
            <div id={`dashboard-sample-${sample.id}`} className="sv-home-sample-detail">
              <video controls playsInline preload="none" poster={sample.poster} width={360} height={640}
                aria-label={`${sample.title}, silent sample clip with on-screen text`}
                aria-describedby={`dashboard-sample-${sample.id}-description`}>
                <source src={sample.video} type="video/mp4" />
              </video>
              <p id={`dashboard-sample-${sample.id}-description`}>{sample.description}</p>
              {sample.id === "podcast" ? (
                <small className="sv-home-sample-credit">
                  Stock footage: cottonbro studio / Pexels. On-screen text illustrates the edit.
                </small>
              ) : null}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
