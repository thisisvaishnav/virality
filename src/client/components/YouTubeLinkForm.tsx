import { useEffect, useRef, useState, type FormEvent } from "react";
import { MEDIA_UNAVAILABLE_MESSAGE, YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE } from "../../shared/media-availability.js";
import { formatDuration } from "../../shared/marketing.js";
import type { YouTubeMetadataPreviewDto } from "../../shared/types.js";
import { api, ApiClientError } from "../lib/api.js";
import { useMediaAvailability } from "../lib/media-availability.js";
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
  placeholder = "Paste a YouTube link...",
  submitLabel = "Create my clips",
  folderTab
}: YouTubeLinkFormProps) {
  const { mediaUnavailable, youtubeUnavailable } = useMediaAvailability();
  const [sourceUrl, setSourceUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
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

    if (youtubeUnavailable || !trimmed) {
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
  }, [sourceUrl, youtubeUnavailable]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (youtubeUnavailable) return;
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      navigate("/signup");
      return;
    }

    setSubmitting(true);
    try {
      const resolved = await inspectUrl(trimmed);
      savePendingSource(toPendingSourceFromPreview(resolved));
      navigate(`/signup?source=${encodeURIComponent(resolved.url)}`);
    } catch {
      // Stay on page and show the validation/unavailable fallback banner
    } finally {
      setSubmitting(false);
    }
  };

  const feedbackNode = (
    <>
      {errorMessage ? (
        <HardwareChassis className="sv-dynamic-feedback sv-dynamic-error sv-border-danger">
          <div role="alert" className="sv-flex-col-sm">
            <Typography variant="body-md" className="sv-error-copy">
              {errorMessage}
            </Typography>
            {showUploadFallback ? (
              <Link
                to="/signup?mode=upload"
                className="sv-upload-fallback-link sv-upload-fallback-accent"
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
                  className="sv-badge-compact"
                >
                  <Typography variant="label-sm" tone="lime">
                    Metadata preview
                  </Typography>
                </SkeuoBadge>
                <SkeuoBadge variant="well" className="sv-badge-compact">
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    {formatDuration(preview.durationSec)}
                  </Typography>
                </SkeuoBadge>
                <SkeuoBadge variant="well" className="sv-badge-compact">
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    {preview.requiredMinutes} processing min
                  </Typography>
                </SkeuoBadge>
              </div>
              <Typography
                variant="title-md"
                tone="default"
                className="sv-truncate"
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
      loading={submitting}
      disabled={youtubeUnavailable}
      onSubmit={(event) => void handleSubmit(event)}
      belowHint={youtubeUnavailable ? (
        <>
          <p role="status">{mediaUnavailable ? MEDIA_UNAVAILABLE_MESSAGE : YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE}</p>
          {!mediaUnavailable ? <Link to="/signup?mode=upload">Upload a video after signing up</Link> : null}
        </>
      ) : (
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
      )}
      feedback={youtubeUnavailable ? null : feedbackNode}
    />
  );
}
