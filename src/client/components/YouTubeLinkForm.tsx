import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatDuration } from "../../shared/marketing.js";
import type { YouTubeMetadataPreviewDto } from "../../shared/types.js";
import { api, ApiClientError } from "../lib/api.js";
import { savePendingSource, toPendingSourceFromPreview } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";

interface YouTubeLinkFormProps {
  inputId: string;
  secondaryCopy?: string;
}

function looksLikeYouTubeUrl(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return trimmed.includes("youtube.com/") || trimmed.includes("youtu.be/");
}

export function YouTubeLinkForm({ inputId, secondaryCopy }: YouTubeLinkFormProps) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<YouTubeMetadataPreviewDto | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showUploadFallback, setShowUploadFallback] = useState(false);

  const inFlightRef = useRef<{
    url: string;
    promise: Promise<YouTubeMetadataPreviewDto>;
  } | null>(null);
  const debounceRef = useRef<number | null>(null);

  const inspectUrl = (rawUrl: string): Promise<YouTubeMetadataPreviewDto> => {
    const trimmed = rawUrl.trim();
    if (preview && preview.url === trimmed) {
      return Promise.resolve(preview);
    }
    if (inFlightRef.current && inFlightRef.current.url === trimmed) {
      return inFlightRef.current.promise;
    }

    setLoading(true);
    setErrorMessage(null);
    setShowUploadFallback(false);

    const promise = api
      .inspectYoutubeMetadata(trimmed)
      .then((result) => {
        setPreview(result);
        setErrorMessage(null);
        setShowUploadFallback(false);
        return result;
      })
      .catch((error: unknown) => {
        setPreview(null);
        if (error instanceof ApiClientError) {
          setErrorMessage(error.message);
          const details = error.details as { manualUploadFallback?: boolean } | undefined;
          setShowUploadFallback(Boolean(details?.manualUploadFallback));
        } else {
          setErrorMessage("Could not inspect YouTube link. Please try again.");
          setShowUploadFallback(false);
        }
        throw error;
      })
      .finally(() => {
        if (inFlightRef.current?.url === trimmed) {
          inFlightRef.current = null;
        }
        setLoading(false);
      });

    inFlightRef.current = { url: trimmed, promise };
    return promise;
  };

  useEffect(() => {
    const trimmed = sourceUrl.trim();
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    if (!trimmed) {
      setPreview(null);
      setErrorMessage(null);
      setShowUploadFallback(false);
      return;
    }

    if (preview && preview.url !== trimmed) {
      setPreview(null);
    }

    if (!looksLikeYouTubeUrl(trimmed)) {
      return;
    }

    debounceRef.current = window.setTimeout(() => {
      void inspectUrl(trimmed).catch(() => {
        // Error state already stored for inline alert rendering
      });
    }, 80);

    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [sourceUrl]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      navigate("/signup");
      return;
    }

    try {
      const resolved = await inspectUrl(trimmed);
      savePendingSource(toPendingSourceFromPreview(resolved));
      navigate(`/signup?source=${encodeURIComponent(resolved.url)}`);
    } catch {
      // Stay on page and show the validation/unavailable fallback banner
    }
  };

  return (
    <div className="youtube-entry-block">
      <form className="hero-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <label htmlFor={inputId} className="sr-only">
          YouTube video link
        </label>
        <input
          id={inputId}
          type="url"
          className="input hero-input"
          placeholder="Paste a YouTube link"
          value={sourceUrl}
          onChange={(event) => setSourceUrl(event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? "Inspecting video..." : "Find clips in my video"}
        </button>
      </form>

      <div className="youtube-entry-links">
        <Link to="/signup?mode=upload" className="text-link">
          Or upload a video file manually
        </Link>
        {secondaryCopy ? <span className="muted">{secondaryCopy}</span> : null}
      </div>

      {errorMessage ? (
        <div className="error-banner metadata-error" role="alert">
          <div className="stack-sm">
            <span>{errorMessage}</span>
            {showUploadFallback ? (
              <Link to="/signup?mode=upload" className="text-link-lime">
                Upload video file directly instead →
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}

      {preview ? (
        <div className="metadata-preview-card" data-testid="metadata-preview-card">
          <img
            src={preview.thumbnailUrl}
            alt={preview.title}
            className="metadata-preview-thumb"
            width={160}
            height={90}
          />
          <div className="metadata-preview-body">
            <div className="metadata-preview-badges">
              <span className="badge badge-lime">Metadata preview</span>
              <span className="badge">{formatDuration(preview.durationSec)}</span>
              <span className="badge">{preview.requiredMinutes} processing min</span>
            </div>
            <strong className="metadata-preview-title">{preview.title}</strong>
            <span className="muted metadata-preview-note">
              Metadata only — no transcription or scoring runs until you verify your email.
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
