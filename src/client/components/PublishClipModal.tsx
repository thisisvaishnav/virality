import { useEffect, useState } from "react";
import type {
  PublishClipResponseDto,
  PublishPlatformTargetInput,
  PublishPrepareResponseDto,
  SocialConnectionDto,
  SocialPlatform
} from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import "../pages/review-board.css";
import {
  Banner,
  Checkbox,
  Field,
  HardwareChassis,
  Icon,
  Input,
  LoadingChassis,
  Modal,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Textarea,
  Typography
} from "./ui/index.js";

export interface PublishClipModalProps {
  clipId: string | null;
  onClose: () => void;
  onPublished: (result: PublishClipResponseDto) => void;
}

function parseHashtagInput(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`));
}

function toScheduleDateTimeFromUtcLabel(timeLabel: string): string {
  const match = timeLabel.match(/^(\d{1,2}):(\d{2})/);
  const now = new Date();
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 12, 0, 0)
  );
  if (match) {
    next.setUTCHours(Number(match[1]), Number(match[2]), 0, 0);
  }
  return next.toISOString().slice(0, 16);
}

export function PublishClipModal({
  clipId,
  onClose,
  onPublished
}: PublishClipModalProps) {
  const { refreshSession } = useAuth();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [prep, setPrep] = useState<PublishPrepareResponseDto | null>(null);
  const [connections, setConnections] = useState<SocialConnectionDto[]>([]);

  const [includeYouTube, setIncludeYouTube] = useState(true);
  const [includeInstagram, setIncludeInstagram] = useState(true);

  const [ytTitle, setYtTitle] = useState("");
  const [ytDescription, setYtDescription] = useState("");
  const [ytHashtags, setYtHashtags] = useState("");

  const [igTitle, setIgTitle] = useState("");
  const [igDescription, setIgDescription] = useState("");
  const [igHashtags, setIgHashtags] = useState("");

  const [publishMode, setPublishMode] = useState<"publish" | "schedule">("publish");
  const [scheduleDateTime, setScheduleDateTime] = useState(() => {
    const tomorrow = new Date(Date.now() + 24 * 3_600_000);
    return tomorrow.toISOString().slice(0, 16);
  });
  const [selectedAdvisoryTime, setSelectedAdvisoryTime] = useState<string | null>(null);

  const [missingPlatforms, setMissingPlatforms] = useState<SocialPlatform[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [connectingOauth, setConnectingOauth] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!clipId) {
      setPrep(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSubmitError(null);
    setMissingPlatforms([]);
    setPublishMode("publish");
    setSelectedAdvisoryTime(null);
    setIncludeYouTube(true);
    setIncludeInstagram(true);

    void api
      .preparePublish(clipId)
      .then((res) => {
        if (cancelled) return;
        setPrep(res);
        setConnections(res.socialConnections);
        setYtTitle(res.suggestions.youtube.title);
        setYtDescription(res.suggestions.youtube.description);
        setYtHashtags(res.suggestions.youtube.hashtags.join(" "));
        setIgTitle(res.suggestions.instagram.title);
        setIgDescription(res.suggestions.instagram.description);
        setIgHashtags(res.suggestions.instagram.hashtags.join(" "));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiClientError
            ? err.message
            : "Could not load publishing details."
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clipId]);

  const buildTargets = (): PublishPlatformTargetInput[] => {
    const targets: PublishPlatformTargetInput[] = [];
    if (includeYouTube) {
      targets.push({
        platform: "youtube",
        title: ytTitle,
        description: ytDescription,
        hashtags: parseHashtagInput(ytHashtags)
      });
    }
    if (includeInstagram) {
      targets.push({
        platform: "instagram",
        title: igTitle,
        description: igDescription,
        hashtags: parseHashtagInput(igHashtags)
      });
    }
    return targets;
  };

  const executePublish = async (targets: PublishPlatformTargetInput[]) => {
    if (!prep) return;
    let scheduledForIso: string | null = null;
    if (publishMode === "schedule") {
      const parsedMs = Date.parse(
        scheduleDateTime.endsWith("Z") ? scheduleDateTime : `${scheduleDateTime}:00.000Z`
      );
      if (Number.isNaN(parsedMs)) {
        setSubmitError("Enter a valid date and time for scheduled publishing.");
        return;
      }
      scheduledForIso = new Date(parsedMs).toISOString();
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.publishClip(prep.clip.id, {
        workspaceId: prep.workspace.id,
        targets,
        scheduledFor: scheduledForIso,
        recommendedTime: selectedAdvisoryTime
      });
      onPublished(res);
      onClose();
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "SOCIAL_CONNECTION_REQUIRED") {
        const details = err.details as { missingPlatforms?: SocialPlatform[] } | undefined;
        setMissingPlatforms(
          details?.missingPlatforms ?? targets.map((t) => t.platform)
        );
      } else {
        setSubmitError(
          err instanceof ApiClientError ? err.message : "Could not publish clip."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handlePressPublish = async () => {
    if (!prep) return;
    setSubmitError(null);
    const targets = buildTargets();
    if (targets.length === 0) {
      setSubmitError("Select YouTube Shorts, Instagram Reels, or both.");
      return;
    }

    const connectedSet = new Set(connections.map((c) => c.platform));
    const missing = targets
      .map((t) => t.platform)
      .filter((platform) => !connectedSet.has(platform));

    if (missing.length > 0) {
      void api
        .trackEvent({
          eventName: "publish_clicked",
          projectId: prep.clip.projectId,
          properties: {
            clipId: prep.clip.id,
            platforms: targets.map((t) => t.platform),
            lazyOauthPrompted: true
          }
        })
        .catch(() => {
          // Non-fatal analytics failure
        });
      setMissingPlatforms(missing);
      return;
    }

    await executePublish(targets);
  };

  const handleConnectLazilyAndPublish = async () => {
    if (!prep || missingPlatforms.length === 0) return;
    setConnectingOauth(true);
    setSubmitError(null);
    try {
      const slug = (prep.workspace.creatorName || prep.workspace.name || "creator")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "");

      const nextConnections = [...connections];
      for (const platform of missingPlatforms) {
        const res = await api.connectSocialDestination(prep.workspace.id, {
          platform,
          accountLabel:
            platform === "youtube"
              ? `${prep.workspace.creatorName || prep.workspace.name} YouTube Shorts`
              : `${prep.workspace.creatorName || prep.workspace.name} Instagram Reels`,
          handle: platform === "youtube" ? `@${slug}_shorts` : `@${slug}.reels`
        });
        const filtered = nextConnections.filter((c) => c.platform !== platform);
        filtered.push(res.connection);
        nextConnections.splice(0, nextConnections.length, ...filtered);
      }

      setConnections(nextConnections);
      setMissingPlatforms([]);
      await refreshSession();
      await executePublish(buildTargets());
    } catch (err: unknown) {
      setSubmitError(
        err instanceof ApiClientError
          ? err.message
          : "Could not connect workspace social account."
      );
    } finally {
      setConnectingOauth(false);
    }
  };

  const ytConn = connections.find((c) => c.platform === "youtube");
  const igConn = connections.find((c) => c.platform === "instagram");
  const advisoryTimes = Array.from(
    new Set([
      ...(prep?.advisoryPostingTimes.youtube ?? []),
      ...(prep?.advisoryPostingTimes.instagram ?? [])
    ])
  );

  const primaryCtaLabel =
    publishMode === "schedule"
      ? "Schedule post"
      : includeYouTube && includeInstagram
      ? "Publish to YouTube & Instagram"
      : includeYouTube
      ? "Publish to YouTube Shorts"
      : includeInstagram
      ? "Publish to Instagram Reels"
      : "Select a destination";

  return (
    <Modal
      open={Boolean(clipId)}
      onClose={onClose}
      closeDisabled={submitting || connectingOauth}
      size="lg"
      showScrews
      showCloseButton={false}
      testId="publish-modal"
      titleId="publish-modal-title"
      className="sv-publish-modal"
      eyebrow={
        <>
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>Unified Publishing · YouTube Shorts &amp; Instagram Reels</span>
          </SkeuoBadge>
          <button
            type="button"
            className="skeuo-pill-tab sv-modal-close"
            data-testid="publish-close-btn"
            disabled={submitting || connectingOauth}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
            <span>Close</span>
          </button>
        </>
      }
      title={prep ? `Publish "${prep.clip.title}"` : "Prepare publishing"}
      footer={
        prep ? (
          <>
            <Typography
              variant="body-md"
              tone="muted"
              style={{ fontSize: "13px", lineHeight: "18px" }}
            >
              TikTok publishing is not included at launch.
            </Typography>
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="publish-submit-btn"
              disabled={submitting || connectingOauth || (!includeYouTube && !includeInstagram)}
              onClick={() => void handlePressPublish()}
            >
              <Icon name="send" size={16} />
              <span>{submitting ? "Publishing..." : primaryCtaLabel}</span>
            </SkeuoButton>
          </>
        ) : undefined
      }
    >
      {loading ? (
        <LoadingChassis compact label="Generating platform-specific copy suggestions..." />
      ) : loadError ? (
        <Banner tone="danger" role="alert">
          {loadError}
        </Banner>
      ) : prep ? (
        <>
          {/* Active workspace destination summary */}
          <RecessedWell
            className="sv-well-pad sv-publish-destination-banner"
            data-testid="publish-destination-summary"
          >
            <div className="sv-stack-xs" style={{ minWidth: 0 }}>
              <Typography variant="label-md" tone="muted">
                Target Workspace Destination
              </Typography>
              <Typography variant="title-md" tone="default">
                {prep.workspace.name}
                {prep.workspace.creatorName ? ` (${prep.workspace.creatorName})` : ""}
              </Typography>
            </div>
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <SkeuoBadge variant={ytConn ? "lime" : "neutral"} size="sm">
                <StatusLed size={7} tone={ytConn ? "lime" : "muted"} />
                <span>
                  YouTube Shorts: {ytConn ? ytConn.handle : "Connects on Publish"}
                </span>
              </SkeuoBadge>
              <SkeuoBadge variant={igConn ? "lime" : "neutral"} size="sm">
                <StatusLed size={7} tone={igConn ? "lime" : "muted"} />
                <span>
                  Instagram Reels: {igConn ? igConn.handle : "Connects on Publish"}
                </span>
              </SkeuoBadge>
            </div>
          </RecessedWell>

          {/* Side-by-side YouTube Shorts & Instagram Reels copy */}
          <div className="sv-grid-2" data-testid="publish-side-by-side">
            <HardwareChassis
              className="sv-publish-platform-col"
              data-testid="publish-panel-youtube"
            >
              <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
                <Checkbox
                  label="YouTube Shorts"
                  checked={includeYouTube}
                  data-testid="publish-toggle-youtube"
                  onChange={(event) => {
                    setIncludeYouTube(event.target.checked);
                    setMissingPlatforms([]);
                  }}
                />
                <SkeuoBadge variant={ytConn ? "lime" : "neutral"} size="sm">
                  {ytConn ? ytConn.handle : "Lazy OAuth"}
                </SkeuoBadge>
              </div>

              <Field htmlFor="publish-yt-title" label="YouTube Shorts Title">
                <Input
                  id="publish-yt-title"
                  data-testid="publish-youtube-title"
                  disabled={!includeYouTube}
                  value={ytTitle}
                  onChange={(event) => setYtTitle(event.target.value)}
                />
              </Field>
              <Field htmlFor="publish-yt-desc" label="YouTube Description">
                <Textarea
                  id="publish-yt-desc"
                  rows={3}
                  data-testid="publish-youtube-description"
                  disabled={!includeYouTube}
                  value={ytDescription}
                  onChange={(event) => setYtDescription(event.target.value)}
                />
              </Field>
              <Field htmlFor="publish-yt-tags" label="YouTube Hashtags">
                <Input
                  id="publish-yt-tags"
                  data-testid="publish-youtube-hashtags"
                  disabled={!includeYouTube}
                  value={ytHashtags}
                  onChange={(event) => setYtHashtags(event.target.value)}
                />
              </Field>
            </HardwareChassis>

            <HardwareChassis
              className="sv-publish-platform-col"
              data-testid="publish-panel-instagram"
            >
              <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
                <Checkbox
                  label="Instagram Reels"
                  checked={includeInstagram}
                  data-testid="publish-toggle-instagram"
                  onChange={(event) => {
                    setIncludeInstagram(event.target.checked);
                    setMissingPlatforms([]);
                  }}
                />
                <SkeuoBadge variant={igConn ? "lime" : "neutral"} size="sm">
                  {igConn ? igConn.handle : "Lazy OAuth"}
                </SkeuoBadge>
              </div>

              <Field htmlFor="publish-ig-title" label="Reels Hook / Title">
                <Input
                  id="publish-ig-title"
                  data-testid="publish-instagram-title"
                  disabled={!includeInstagram}
                  value={igTitle}
                  onChange={(event) => setIgTitle(event.target.value)}
                />
              </Field>
              <Field htmlFor="publish-ig-desc" label="Instagram Caption">
                <Textarea
                  id="publish-ig-desc"
                  rows={3}
                  data-testid="publish-instagram-description"
                  disabled={!includeInstagram}
                  value={igDescription}
                  onChange={(event) => setIgDescription(event.target.value)}
                />
              </Field>
              <Field htmlFor="publish-ig-tags" label="Instagram Hashtags">
                <Input
                  id="publish-ig-tags"
                  data-testid="publish-instagram-hashtags"
                  disabled={!includeInstagram}
                  value={igHashtags}
                  onChange={(event) => setIgHashtags(event.target.value)}
                />
              </Field>
            </HardwareChassis>
          </div>

          {/* Advisory posting-time suggestions & scheduling */}
          <RecessedWell
            className="sv-well-pad sv-stack-sm"
            data-testid="advisory-posting-times"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
              <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                <Typography variant="title-md" tone="default">
                  Timing &amp; Scheduling
                </Typography>
                <Typography
                  variant="body-md"
                  tone="muted"
                  style={{ fontSize: "13px", lineHeight: "18px" }}
                >
                  {prep.advisoryPostingTimes.advisoryNote}
                </Typography>
                {prep.workspace.postingSchedule ? (
                  <Typography
                    variant="body-md"
                    tone="muted"
                    style={{ fontSize: "13px", lineHeight: "18px" }}
                  >
                    Workspace rule ({prep.workspace.postingSchedule.timezone}):{" "}
                    {prep.workspace.postingSchedule.preferredDays.join(", ") || "Daily"} ·{" "}
                    {prep.workspace.postingSchedule.preferredTimes.join(", ") || "Flexible"}{" "}
                    {prep.workspace.postingSchedule.cadenceNote
                      ? `— ${prep.workspace.postingSchedule.cadenceNote}`
                      : ""}
                  </Typography>
                ) : null}
              </div>

              <div className="sv-cluster" style={{ gap: "8px" }}>
                <SkeuoButton
                  variant={publishMode === "publish" ? "tab-active" : "tab"}
                  size="sm"
                  data-testid="publish-mode-publish"
                  onClick={() => setPublishMode("publish")}
                >
                  Publish now
                </SkeuoButton>
                <SkeuoButton
                  variant={publishMode === "schedule" ? "tab-active" : "tab"}
                  size="sm"
                  data-testid="publish-mode-schedule"
                  onClick={() => setPublishMode("schedule")}
                >
                  <Icon name="schedule" size={15} />
                  <span>Schedule</span>
                </SkeuoButton>
              </div>
            </div>

            {advisoryTimes.length > 0 ? (
              <div className="sv-cluster" style={{ gap: "8px" }}>
                <Typography variant="label-md" tone="muted">
                  Advisory times:
                </Typography>
                {advisoryTimes.map((timeLabel) => (
                  <SkeuoButton
                    key={timeLabel}
                    variant={selectedAdvisoryTime === timeLabel ? "tab-active" : "tab"}
                    size="sm"
                    className="sv-advisory-chip"
                    data-testid={`advisory-time-chip-${timeLabel}`}
                    onClick={() => {
                      setPublishMode("schedule");
                      setSelectedAdvisoryTime(timeLabel);
                      setScheduleDateTime(toScheduleDateTimeFromUtcLabel(timeLabel));
                    }}
                  >
                    {timeLabel}
                  </SkeuoButton>
                ))}
              </div>
            ) : null}

            {publishMode === "schedule" ? (
              <Field
                htmlFor="publish-schedule-dt"
                label="Scheduled UTC date & time"
                className="sv-publish-schedule-field"
              >
                <Input
                  id="publish-schedule-dt"
                  type="datetime-local"
                  data-testid="publish-schedule-input"
                  value={scheduleDateTime}
                  onChange={(event) => {
                    setScheduleDateTime(event.target.value);
                    setSelectedAdvisoryTime(null);
                  }}
                />
              </Field>
            ) : null}
          </RecessedWell>

          {/* Lazy OAuth connection prompt when pressing Publish on an unconnected destination */}
          {missingPlatforms.length > 0 ? (
            <HardwareChassis
              className="sv-well-pad sv-stack-sm sv-publish-oauth-prompt"
              data-testid="lazy-oauth-prompt"
            >
              <Typography variant="title-md" tone="default">
                Connect{" "}
                {missingPlatforms
                  .map((p) => (p === "youtube" ? "YouTube Shorts" : "Instagram Reels"))
                  .join(" & ")}{" "}
                to {prep.workspace.name}
              </Typography>
              <Typography
                variant="body-md"
                tone="muted"
                style={{ fontSize: "13px", lineHeight: "19px" }}
              >
                Social accounts are connected on demand per client workspace so you never
                post to the wrong creator channel. Authorize{" "}
                <strong>{prep.workspace.creatorName || prep.workspace.name}</strong> to
                complete publishing.
              </Typography>
              <div className="sv-cluster" style={{ gap: "8px" }}>
                <SkeuoButton
                  variant="lime"
                  size="sm"
                  data-testid="lazy-oauth-connect-btn"
                  disabled={connectingOauth}
                  onClick={() => void handleConnectLazilyAndPublish()}
                >
                  <Icon name="link" size={15} />
                  <span>
                    {connectingOauth
                      ? "Connecting & publishing..."
                      : `Connect & ${publishMode === "schedule" ? "schedule" : "publish"} to ${prep.workspace.name}`}
                  </span>
                </SkeuoButton>
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  onClick={() => setMissingPlatforms([])}
                >
                  Cancel
                </SkeuoButton>
              </div>
            </HardwareChassis>
          ) : null}

          {submitError ? (
            <Banner tone="danger" role="alert">
              {submitError}
            </Banner>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
