import { formatRetentionRemaining } from "../../../shared/retention.js";
import {
  CLIP_TYPE_LABELS,
  QUALITY_MODE_LABELS,
  type PaywallFeature,
  type ProjectConfigDto,
  type ProjectDto,
  type QualityFramingDto,
  type SourceDto
} from "../../../shared/types.js";
import type { DeleteTarget } from "../DeleteConfirmationModal.js";
import { PageHeader } from "../layout/index.js";
import { Banner, Icon, SkeuoBadge, SkeuoButton, StatusLed } from "../ui/index.js";

export interface ProjectReviewHeaderProps {
  project: ProjectDto;
  source: SourceDto;
  config: ProjectConfigDto;
  qualityFraming: QualityFramingDto;
  momentCount: number;
  hasClips: boolean;
  isFreeTrialPlan: boolean;
  isExpired: boolean;
  onRequestPaywall: (feature: PaywallFeature) => void;
  onRequestDelete: (target: DeleteTarget) => void;
}

/**
 * Top quality framing badges, retention status, page actions, and lock/expiry banners
 * for ProjectReviewPage.
 */
export function ProjectReviewHeader({
  project,
  source,
  config,
  qualityFraming,
  momentCount,
  hasClips,
  isFreeTrialPlan,
  isExpired,
  onRequestPaywall,
  onRequestDelete
}: ProjectReviewHeaderProps) {
  return (
    <>
      <div className="sv-stack-sm">
        <div className="sv-cluster sv-gap-sm">
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>{qualityFraming.headline}</span>
          </SkeuoBadge>
          <SkeuoBadge variant="well" size="sm">
            {CLIP_TYPE_LABELS[config.clipType]}
          </SkeuoBadge>
          <SkeuoBadge variant="neutral" size="sm">
            {QUALITY_MODE_LABELS[config.qualityMode]}
          </SkeuoBadge>
          {config.framingTemplate ? (
            <SkeuoBadge variant="neutral" size="sm" data-testid="project-framing-badge">
              {config.framingTemplate.layout === "stacked"
                ? "Two cams · Cam 2 top / Cam 1 bottom"
                : "One cam"}
              {config.framingTemplate.tracking === "face" ? " · Follow faces" : ""}
              {config.captionEnabled === false ? " · Captions off" : ""}
              {config.bannerEnabled && config.framingTemplate.layout === "stacked"
                ? " · Seam banner"
                : ""}
            </SkeuoBadge>
          ) : null}
          {!project.isTrial ? (
            <>
              <SkeuoBadge
                variant={
                  source.status === "deleted" ||
                  source.status === "expired" ||
                  project.isSourceExpired
                    ? "warning"
                    : "neutral"
                }
                size="sm"
                data-testid="project-source-retention"
              >
                Source:{" "}
                {source.status === "deleted"
                  ? "Deleted"
                  : source.status === "expired" || project.isSourceExpired
                  ? "Expired"
                  : formatRetentionRemaining({
                      isExpired: false,
                      remainingDays: project.sourceRemainingDays,
                      remainingHours: project.sourceRemainingHours
                    }) ?? "30d left"}
              </SkeuoBadge>
              {project.clipRetentionExpiresAt || hasClips ? (
                <SkeuoBadge
                  variant={project.isClipExpired ? "warning" : "neutral"}
                  size="sm"
                  data-testid="project-clip-retention"
                >
                  Clips:{" "}
                  {project.isClipExpired
                    ? "Expired"
                    : formatRetentionRemaining({
                        isExpired: false,
                        remainingDays: project.clipRemainingDays,
                        remainingHours: project.clipRemainingHours
                      }) ?? "90d left"}
                </SkeuoBadge>
              ) : null}
            </>
          ) : (
            <SkeuoBadge
              variant={isExpired ? "warning" : "neutral"}
              size="sm"
              data-testid="project-trial-retention"
            >
              Trial:{" "}
              {isExpired
                ? "Expired (24h)"
                : formatRetentionRemaining({
                    isExpired: false,
                    remainingDays: project.sourceRemainingDays,
                    remainingHours: project.sourceRemainingHours,
                    isTrial: true
                  }) ?? "24h left"}
            </SkeuoBadge>
          )}
          {qualityFraming.fewerResultsExplanation ? (
        <Banner
          tone="info"
          role="status"
          testId="fewer-results-banner"
          title={`Returned ${qualityFraming.returnedCount ?? momentCount} of up to ${qualityFraming.requestedCount} requested shorts`}
        >
          {qualityFraming.fewerResultsExplanation}
        </Banner>
      ) : null}

      {isExpired && isFreeTrialPlan ? (
            <SkeuoBadge
              variant="danger"
              size="sm"
              data-testid="project-expired-status"
            >
              Expired (24h trial ended)
            </SkeuoBadge>
          ) : null}
        </div>

        <PageHeader
          title={`Moment Review — ${project.title}`}
          description={
            momentCount > 0
              ? isFreeTrialPlan
                ? `Showing ${momentCount} diverse trial moment${
                    momentCount === 1 ? "" : "s"
                  } (up to 3 clips, never padded · 720p watermarked · 24h retention).`
                : `Showing ${momentCount} quality moment${
                    momentCount === 1 ? "" : "s"
                  } (up to 20 quality clips, never padded · 30d source / 90d clip retention).`
              : "Zero moments met the active quality bar for this run."
          }
          actions={
            <>
              {source.status !== "expired" && source.status !== "deleted" ? (
                <SkeuoButton
                  to={`/dashboard/configure?projectId=${project.id}`}
                  variant="tab"
                  size="sm"
                >
                  <Icon name="tune" size={15} />
                  <span>Adjust settings in Configure</span>
                </SkeuoButton>
              ) : null}
              {source.status !== "deleted" ? (
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  data-testid="delete-source-btn"
                  onClick={() =>
                    onRequestDelete({
                      kind: "source",
                      id: source.id,
                      title: source.title
                    })
                  }
                >
                  <Icon name="delete" size={15} />
                  <span>Delete source</span>
                </SkeuoButton>
              ) : null}
              <SkeuoButton
                variant="danger"
                size="sm"
                data-testid="delete-project-btn"
                onClick={() =>
                  onRequestDelete({
                    kind: "project",
                    id: project.id,
                    title: project.title
                  })
                }
              >
                <Icon name="delete" size={15} />
                <span>Delete project</span>
              </SkeuoButton>
            </>
          }
        />
      </div>

      {qualityFraming.fewerResultsExplanation ? (
        <Banner
          tone="info"
          role="status"
          testId="fewer-results-banner"
          title={`Returned ${qualityFraming.returnedCount ?? momentCount} of up to ${qualityFraming.requestedCount} requested shorts`}
        >
          {qualityFraming.fewerResultsExplanation}
        </Banner>
      ) : null}

      {isExpired && isFreeTrialPlan ? (
        <Banner
          tone="danger"
          role="status"
          testId="expired-project-banner"
          title="Trial expired after 24 hours — project actions are locked"
          actions={
            <>
              <SkeuoButton to="/dashboard/workspaces" variant="tab" size="sm">
                Prepare workspaces
              </SkeuoButton>
              <SkeuoButton
                variant="lime"
                size="sm"
                data-testid="expired-banner-upgrade-btn"
                onClick={() => onRequestPaywall("expired")}
              >
                Upgrade to restore
              </SkeuoButton>
            </>
          }
        >
          Your discovered moments and clip summaries remain visible. Editing, rendering,
          downloading, and publishing require an active Pro or Agency plan.
        </Banner>
      ) : null}

      {!isFreeTrialPlan && (source.status === "expired" || project.isSourceExpired) ? (
        <Banner
          tone="warning"
          role="status"
          testId="source-expired-banner"
          title="Source retention (30 days) has ended"
        >
          New analysis and reruns on this source are blocked, while unexpired clips remain
          accessible for download and publishing up to 90 days.
        </Banner>
      ) : null}

      {source.status === "deleted" ? (
        <Banner
          tone="warning"
          role="status"
          testId="source-deleted-banner"
          title="Source asset deleted"
        >
          The source video and cached transcripts were removed from Virality. New analysis
          and reruns are disabled; any existing clips remain accessible until their
          retention ends.
        </Banner>
      ) : null}
    </>
  );
}
