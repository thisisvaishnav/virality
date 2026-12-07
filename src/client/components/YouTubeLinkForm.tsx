import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatDuration } from "../../shared/marketing.js";
import type { YouTubeMetadataPreviewDto } from "../../shared/types.js";
import { api, ApiClientError } from "../lib/api.js";
import { savePendingSource, toPendingSourceFromPreview } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";
import {
  HardwareChassis,
  Icon,
  RecessedInputBar,
  SkeuoBadge,
  Typography,
  YouTubeBadgeIcon
} from "./ui/index.js";

interface YouTubeLinkFormProps {
  inputId: string;
  secondaryCopy?: string;
  variant?: "skeuo" | "legacy";
  placeholder?: string;
  submitLabel?: string;
  folderTab?: {
    label: string;
    href: string;
  };
}

function looksLikeYouTubeUrl(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return trimmed.includes("youtube.com/") || trimmed.includes("youtu.be/");
}

export function YouTubeLinkForm({
  inputId,
  secondaryCopy,
  variant = "skeuo",
  placeholder = "Paste a YouTube link...",
  submitLabel = "Create my clips",
  folderTab
}: YouTubeLinkFormProps) {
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

  if (variant === "skeuo") {
    const feedbackNode = (
      <>
        {errorMessage ? (
          <HardwareChassis
            className="sv-dynamic-feedback sv-dynamic-error"
            style={{ borderColor: "rgba(255, 180, 171, 0.45)" }}
          >
            <div role="alert" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <Typography variant="body-md" style={{ color: "var(--sv-dark-error)" }}>
                {errorMessage}
              </Typography>
              {showUploadFallback ? (
                <Link
                  to="/signup?mode=upload"
                  className="sv-upload-fallback-link"
                  style={{ color: "var(--sv-acid-lime)", fontWeight: 600 }}
                >
                  Upload video file directly instead →
                </Link>
              ) : null}
            </div>
          </HardwareChassis>
        ) : null}

        {preview ? (
          <HardwareChassis className="sv-dynamic-feedback">
            <div className="sv-metadata-card" data-testid="metadata-preview-card">
              <img
                src={preview.thumbnailUrl}
                alt={preview.title}
                className="sv-metadata-thumb"
                width={112}
                height={63}
              />
              <div className="sv-metadata-body">
                <div className="sv-metadata-badges">
                  <SkeuoBadge
                    variant="tab-active"
                    style={{ padding: "2px 8px" }}
                  >
                    <Typography variant="label-sm" tone="lime">
                      Metadata preview
                    </Typography>
                  </SkeuoBadge>
                  <SkeuoBadge variant="well" style={{ padding: "2px 8px" }}>
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      {formatDuration(preview.durationSec)}
                    </Typography>
                  </SkeuoBadge>
                  <SkeuoBadge variant="well" style={{ padding: "2px 8px" }}>
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      {preview.requiredMinutes} processing min
                    </Typography>
                  </SkeuoBadge>
                </div>
                <Typography
                  variant="title-md"
                  tone="default"
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  }}
                >
                  {preview.title}
                </Typography>
                <Typography variant="label-sm" tone="muted">
                  Metadata only — no transcription or scoring runs until you verify your email.
                </Typography>
              </div>
            </div>
          </HardwareChassis>
        ) : null}
      </>
    );

    return (
      <RecessedInputBar
        folderTab={
          folderTab
            ? {
                label: folderTab.label,
                href: folderTab.href,
                icon: <Icon name="movie" size={16} />
              }
            : undefined
        }
        leadingIcon={<YouTubeBadgeIcon width={26} height={18} />}
        inputProps={{
          id: inputId,
          type: "url",
          "aria-label": "Paste a YouTube link",
          placeholder,
          value: sourceUrl,
          onChange: (event) => setSourceUrl(event.target.value)
        }}
        submitLabel={submitLabel}
        submitLoadingLabel="Inspecting..."
        loading={loading}
        onSubmit={(event) => void handleSubmit(event)}
        belowHint={
          <>
            <Link to="/signup?mode=upload" className="sv-upload-fallback-link">
              Or upload a video file manually
            </Link>
            {secondaryCopy ? (
              <Typography variant="label-sm" tone="muted">
                {secondaryCopy}
              </Typography>
            ) : null}
          </>
        }
        feedback={feedbackNode}
      />
    );
  }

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
