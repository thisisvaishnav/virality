import { useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import { navigate } from "../lib/router.js";

const PENDING_STORAGE_KEY = "virality.pendingSource";

export function LandingPage() {
  const [sourceUrl, setSourceUrl] = useState("");

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      navigate("/signup");
      return;
    }
    try {
      sessionStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({ url: trimmed, meta: null })
      );
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
    navigate(`/signup?source=${encodeURIComponent(trimmed)}`);
  };

  return (
    <div>
      <PublicHeader />
      <main className="container hero">
        <span className="eyebrow">Built for professional clippers</span>
        <h1 className="hero-title">Turn one long video into ready-to-approve clips</h1>
        <p className="hero-subtitle">
          Virality finds the strongest moments, scores them, and applies each client&apos;s
          saved style, so you review instead of scrub.
        </p>

        <form className="hero-form" onSubmit={handleSubmit}>
          <input
            type="url"
            className="input hero-input"
            aria-label="YouTube video link"
            placeholder="Paste a YouTube link"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            Find clips in my video
          </button>
        </form>

        <p className="trust-row">
          Never used for training · Delete anytime · No card required
        </p>

        <section className="card" style={{ marginTop: "48px" }}>
          <div className="row-between">
            <div className="stack-sm">
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>
                One long video in. Ready-to-approve clips out.
              </h2>
              <p className="muted" style={{ margin: 0 }}>
                Stop watching the whole video just to find 30 seconds worth posting.
              </p>
            </div>
            <span className="badge badge-lime">Up to 20 quality clips</span>
          </div>
        </section>
      </main>
    </div>
  );
}
