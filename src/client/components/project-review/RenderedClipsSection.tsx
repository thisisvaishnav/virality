import { useEffect, useRef, useState } from "react";
import { useProviderAvailability } from "../../lib/provider-availability.js";
import { formatRetentionRemaining } from "../../../shared/retention.js";
import type {
  AspectRatio,
  ClipDto,
  PaywallFeature,
  ProjectClipsResultDto,
  RenderStatus
} from "../../../shared/types.js";
import { api } from "../../lib/api.js";
import { ClipEditorPanel } from "../ClipEditorPanel.js";
import type { DeleteTarget } from "../DeleteConfirmationModal.js";
import {
  Banner,
  HardwareChassis,
  Icon,
  ProgressBar,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  type SkeuoBadgeVariant,
  type StatusLedTone
} from "../ui/index.js";

export const RENDER_STATUS_META: Record<
  RenderStatus,
  {
    progressPct: number;
    badgeVariant: SkeuoBadgeVariant;
    ledTone: StatusLedTone;
    label: string;
    pulse: boolean;
  }
> = {
  ready: {
    progressPct: 100,
    badgeVariant: "lime",
    ledTone: "lime",
    label: "Ready",
    pulse: false
  },
  rendering: {
    progressPct: 55,
    badgeVariant: "info",
    ledTone: "info",
    label: "Rendering...",
    pulse: true
  },
  queued: {
    progressPct: 15,
    badgeVariant: "neutral",
    ledTone: "muted",
    label: "Queued",
    pulse: true
  },
  failed: {
    progressPct: 100,
    badgeVariant: "danger",
    ledTone: "danger",
    label: "Failed",
    pulse: false
  }
};

interface RenderedClipCardProps {
  clip: ClipDto;
  canPublish: boolean;
  youtubeSource: boolean;
  isFreeTrialPlan: boolean;
  isExpired: boolean;
  onEditClip: (clipId: string) => void;
  onPublishClip: (clipId: string) => void;
  onRetryClip: (clipId: string) => void;
  onDeleteClip: (target: DeleteTarget) => void;
  onRequestPaywall: (feature: PaywallFeature) => void;
}

function RenderedClipCard({
  clip,
  canPublish,
  youtubeSource,
  isFreeTrialPlan,
  isExpired,
  onEditClip,
  onPublishClip,
  onRetryClip,
  onDeleteClip,
  onRequestPaywall
}: RenderedClipCardProps) {
  const statusMeta = RENDER_STATUS_META[clip.renderStatus];
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, []);

  const handleTogglePlay = async () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      objectUrlRef.current = null;
      setPreviewUrl(null);
      setPreviewError(null);
      return;
    }
    if (!clip.mediaUrl || loadingPreview) return;
    if (isExpired) {
      onRequestPaywall("expired");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const blob = await api.fetchClipMediaBlob(clip.mediaUrl, controller.signal);
      if (controller.signal.aborted) return;
      const nextUrl = URL.createObjectURL(blob);
      objectUrlRef.current = nextUrl;
      setPreviewUrl(nextUrl);
    } catch {
      if (!controller.signal.aborted) {
        setPreviewError("Could not play this clip right now. Try downloading it instead.");
      }
    } finally {
      if (!controller.signal.aborted) setLoadingPreview(false);
    }
  };

  return (
    <article
      className="skeuo-well sv-well-pad sv-stack-sm sv-review-clip-card"
      data-testid={`clip-card-${clip.id}`}
      data-clip-status={clip.renderStatus}
    >
      <div className="sv-stack-sm">
        <div className="sv-row-between sv-row-wrap sv-gap-sm">
          <SkeuoBadge
            variant={statusMeta.badgeVariant}
            size="sm"
            data-testid={`clip-status-${clip.id}`}
          >
            <StatusLed
              size={7}
              tone={statusMeta.ledTone}
              pulse={statusMeta.pulse}
            />
            <span>{statusMeta.label}</span>
          </SkeuoBadge>
          <div className="sv-cluster sv-gap-xs">
            {clip.retentionExpiresAt || clip.isExpired ? (
              <SkeuoBadge
                variant={clip.isExpired ? "warning" : "neutral"}
                size="sm"
                data-testid={`clip-retention-${clip.id}`}
              >
                {clip.isExpired
                  ? "Expired"
                  : `Retention: ${formatRetentionRemaining({
                      isExpired: clip.isExpired,
                      remainingDays: clip.remainingDays,
                      remainingHours: clip.remainingHours,
                      isTrial: isFreeTrialPlan
                    })}`}
              </SkeuoBadge>
            ) : null}
            <SkeuoBadge variant="chassis" size="sm">
              {clip.resolution} · {clip.watermarked ? "Watermarked" : "Clean"}
            </SkeuoBadge>
          </div>
        </div>

        <Typography as="strong" variant="title-md" tone="default">
          {clip.title}
        </Typography>
        <Typography variant="label-sm" tone="muted" tabularNums>
          {Math.round(clip.durationSec)}s · {clip.resolution}
        </Typography>

        {clip.renderStatus !== "ready" ? (
          <ProgressBar
            value={statusMeta.progressPct}
            max={100}
            size="sm"
            tone={clip.renderStatus === "failed" ? "danger" : "lime"}
            ariaLabel={`Render progress for ${clip.title}`}
          />
        ) : null}

        {previewUrl ? (
          <video
            className="sv-moment-preview-video"
            data-testid={`clip-video-${clip.id}`}
            src={previewUrl}
            controls
            autoPlay
            playsInline
            aria-label={`Play clip ${clip.title}`}
            onError={() => {
              URL.revokeObjectURL(previewUrl);
              objectUrlRef.current = null;
              setPreviewUrl(null);
              setPreviewError("This clip couldn’t play in your browser. Try downloading it.");
            }}
          />
        ) : null}

        {previewError ? (
          <Banner tone="danger" role="status">
            {previewError}
          </Banner>
        ) : null}
      </div>

      {clip.renderStatus === "ready" ? (
        <div className="sv-cluster sv-gap-sm">
          {clip.isExpired && !isFreeTrialPlan ? (
            <SkeuoBadge variant="warning" size="sm">
              Clip expired (90-day retention ended)
            </SkeuoBadge>
          ) : (
            <>
              {clip.mediaUrl ? (
                <SkeuoButton
                  variant={previewUrl ? "tab-active" : "lime"}
                  size="sm"
                  disabled={loadingPreview}
                  data-testid={`play-clip-btn-${clip.id}`}
                  onClick={() => void handleTogglePlay()}
                >
                  <Icon name={previewUrl ? "close" : "play_arrow"} size={14} />
                  <span>
                    {loadingPreview
                      ? "Loading..."
                      : previewUrl
                        ? "Close player"
                        : "Play clip"}
                  </span>
                </SkeuoButton>
              ) : null}
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid={`edit-clip-btn-${clip.id}`}
                onClick={() =>
                  isExpired ? onRequestPaywall("expired") : onEditClip(clip.id)
                }
              >
                <Icon name="edit" size={14} />
                <span>Edit clip</span>
              </SkeuoButton>
              {clip.mediaUrl ? (
                isExpired ? (
                  <SkeuoButton
                    variant="tab"
                    size="sm"
                    data-testid={`download-clip-locked-${clip.id}`}
                    onClick={() => onRequestPaywall("expired")}
                  >
                    <Icon name="lock" size={14} />
                    <span>Download locked</span>
                  </SkeuoButton>
                ) : (
                  <SkeuoButton
                    href={clip.mediaUrl}
                    download={`virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`}
                    variant="tab"
                    size="sm"
                    data-testid={`download-clip-btn-${clip.id}`}
                    onClick={(event) => {
                      event.preventDefault();
                      void api.downloadClipMedia(
                        clip.mediaUrl!,
                        `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                      );
                    }}
                  >
                    <Icon name="download" size={14} />
                    <span>Download clip</span>
                  </SkeuoButton>
                )
              ) : null}
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid={`post-clip-btn-${clip.id}`}
                disabled={!canPublish}
                onClick={() =>
                  isExpired
                    ? onRequestPaywall("expired")
                    : isFreeTrialPlan
                    ? onRequestPaywall("post")
                    : onPublishClip(clip.id)
                }
              >
                <Icon name="send" size={14} />
                <span>{canPublish ? "Publish" : "Publishing unavailable"}</span>
              </SkeuoButton>
              {isFreeTrialPlan ? (
                <>
                  <SkeuoButton
                    variant="tab"
                    size="sm"
                    data-testid={`export-1080p-btn-${clip.id}`}
                    onClick={() =>
                      onRequestPaywall(isExpired ? "expired" : "resolution_1080p")
                    }
                  >
                    1080p
                  </SkeuoButton>
                  <SkeuoButton
                    variant="tab"
                    size="sm"
                    data-testid={`clean-export-btn-${clip.id}`}
                    onClick={() =>
                      onRequestPaywall(isExpired ? "expired" : "clean_export")
                    }
                  >
                    Clean export
                  </SkeuoButton>
                </>
              ) : null}
            </>
          )}
          <SkeuoButton
            variant="danger"
            size="sm"
            data-testid={`delete-clip-btn-${clip.id}`}
            onClick={() =>
              onDeleteClip({
                kind: "clip",
                id: clip.id,
                title: clip.title
              })
            }
          >
            <Icon name="delete" size={14} />
            <span>Delete clip</span>
          </SkeuoButton>
        </div>
      ) : null}

      {clip.renderStatus === "failed" ? (
        <div className="sv-stack-sm">
          <Banner tone="danger" role="status">
            {clip.renderError ?? "Render failed."}
            {clip.autoRetryCount > 0 ? " (Automatic retry failed)" : ""}
          </Banner>
          <SkeuoButton
            variant="tab"
            size="sm"
            data-testid={`retry-clip-btn-${clip.id}`}
            onClick={() => onRetryClip(clip.id)}
          >
            <Icon name="refresh" size={14} />
            <span>Retry render</span>
          </SkeuoButton>
          {youtubeSource ? (
            <SkeuoButton to="/dashboard/configure" variant="ghost" size="sm">Upload original</SkeuoButton>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export interface RenderedClipsSectionProps {
  clipsData: ProjectClipsResultDto;
  youtubeSource: boolean;
  aspectRatio: AspectRatio;
  totalDuration: number;
  isFreeTrialPlan: boolean;
  isExpired: boolean;
  editingClipId: string | null;
  onEditClip: (clipId: string) => void;
  onCloseEditor: () => void;
  onClipUpdated: (updated: ClipDto) => void;
  onPublishClip: (clipId: string) => void;
  onRetryClip: (clipId: string) => void;
  onDeleteClip: (target: DeleteTarget) => void;
  onRequestPaywall: (feature: PaywallFeature) => void;
}

/**
 * Progressive render queue summary, clip cards grid, and inline ClipEditorPanel.
 */
export function RenderedClipsSection({
  clipsData,
  youtubeSource,
  aspectRatio,
  totalDuration,
  isFreeTrialPlan,
  isExpired,
  editingClipId,
  onEditClip,
  onCloseEditor,
  onClipUpdated,
  onPublishClip,
  onRetryClip,
  onDeleteClip,
  onRequestPaywall
}: RenderedClipsSectionProps) {
  const canPublish = useProviderAvailability()?.socialPublishing === true;
  const activeClip = editingClipId
    ? clipsData.clips.find((c) => c.id === editingClipId)
    : undefined;

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-md"
      data-testid="rendered-clips-section"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-md">
        <div className="sv-stack-xs sv-min-0">
          <Typography as="h2" variant="title-lg" tone="default">
            Your clips
          </Typography>
          <Typography as="p" variant="body-md" tone="muted" className="sv-text-md">
            Play, download, or publish completed clips as they finish rendering.
          </Typography>
        </div>
        <div className="sv-cluster sv-gap-sm" data-testid="render-progress-summary">
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>
              {clipsData.summary.ready} of {clipsData.summary.total} ready
            </span>
          </SkeuoBadge>
          {clipsData.summary.rendering + clipsData.summary.queued > 0 ? (
            <SkeuoBadge variant="info" size="sm">
              <StatusLed size={7} tone="info" pulse />
              <span>
                {clipsData.summary.rendering + clipsData.summary.queued} rendering
              </span>
            </SkeuoBadge>
          ) : null}
          {clipsData.summary.failed > 0 ? (
            <SkeuoBadge variant="danger" size="sm">
              <StatusLed size={7} tone="danger" />
              <span>{clipsData.summary.failed} failed</span>
            </SkeuoBadge>
          ) : null}
          <SkeuoButton
            to="/dashboard/board"
            variant="tab"
            size="sm"
            data-testid="review-board-link"
          >
            Approval Board
          </SkeuoButton>
        </div>
      </div>

      <div className="sv-review-clips-grid">
        {clipsData.clips.map((clip) => (
          <RenderedClipCard
            key={clip.id}
            clip={clip}
            canPublish={canPublish}
            youtubeSource={youtubeSource}
            isFreeTrialPlan={isFreeTrialPlan}
            isExpired={isExpired}
            onEditClip={onEditClip}
            onPublishClip={onPublishClip}
            onRetryClip={onRetryClip}
            onDeleteClip={onDeleteClip}
            onRequestPaywall={onRequestPaywall}
          />
        ))}
      </div>

      {activeClip && activeClip.renderStatus === "ready" ? (
        <ClipEditorPanel
          clip={activeClip}
          aspectRatio={aspectRatio}
          sourceDurationSec={totalDuration}
          isFreeTrialPlan={isFreeTrialPlan}
          isExpired={isExpired}
          onRequestPaywall={onRequestPaywall}
          onUpdated={onClipUpdated}
          onClose={onCloseEditor}
        />
      ) : null}
    </HardwareChassis>
  );
}
