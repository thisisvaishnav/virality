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

  useEffect(() => {
    if (!clipId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clipId, onClose]);

  if (!clipId) {
    return null;
  }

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
    <div
      className="paywall-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="card publish-modal-wide stack-md"
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-modal-title"
        data-testid="publish-modal"
      >
        <div className="row-between">
          <div className="stack-sm" style={{ gap: "2px" }}>
            <span className="badge badge-lime" style={{ alignSelf: "flex-start" }}>
              Unified Publishing · YouTube Shorts &amp; Instagram Reels
            </span>
            <h2 id="publish-modal-title" style={{ margin: 0, fontSize: "1.25rem" }}>
              {prep ? `Publish "${prep.clip.title}"` : "Prepare publishing"}
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="publish-close-btn"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {loading ? (
          <p className="muted" style={{ margin: 0 }}>
            Generating platform-specific copy suggestions...
          </p>
        ) : loadError ? (
          <p className="error-text" style={{ margin: 0 }}>
            {loadError}
          </p>
        ) : prep ? (
          <>
            {/* Active workspace destination summary */}
            <div
              className="card-subtle destination-banner"
              data-testid="publish-destination-summary"
            >
              <div className="stack-sm" style={{ gap: "2px" }}>
                <span className="kv-label">Target Workspace Destination</span>
                <strong>
                  {prep.workspace.name}
                  {prep.workspace.creatorName ? ` (${prep.workspace.creatorName})` : ""}
                </strong>
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <span className={`badge ${ytConn ? "badge-lime" : ""}`}>
                  YouTube Shorts: {ytConn ? ytConn.handle : "Connects on Publish"}
                </span>
                <span className={`badge ${igConn ? "badge-lime" : ""}`}>
                  Instagram Reels: {igConn ? igConn.handle : "Connects on Publish"}
                </span>
              </div>
            </div>

            {/* Side-by-side YouTube Shorts & Instagram Reels copy */}
            <div className="grid-2" data-testid="publish-side-by-side">
              <div className="card-subtle stack-sm publish-platform-col" data-testid="publish-panel-youtube">
                <div className="row-between">
                  <label style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={includeYouTube}
                      data-testid="publish-toggle-youtube"
                      onChange={(event) => {
                        setIncludeYouTube(event.target.checked);
                        setMissingPlatforms([]);
                      }}
                    />
                    YouTube Shorts
                  </label>
                  <span className="badge">{ytConn ? ytConn.handle : "Lazy OAuth"}</span>
                </div>

                <div className="field">
                  <label htmlFor="publish-yt-title">YouTube Shorts Title</label>
                  <input
                    id="publish-yt-title"
                    className="input"
                    data-testid="publish-youtube-title"
                    disabled={!includeYouTube}
                    value={ytTitle}
                    onChange={(event) => setYtTitle(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="publish-yt-desc">YouTube Description</label>
                  <textarea
                    id="publish-yt-desc"
                    rows={3}
                    className="input"
                    data-testid="publish-youtube-description"
                    disabled={!includeYouTube}
                    value={ytDescription}
                    onChange={(event) => setYtDescription(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="publish-yt-tags">YouTube Hashtags</label>
                  <input
                    id="publish-yt-tags"
                    className="input"
                    data-testid="publish-youtube-hashtags"
                    disabled={!includeYouTube}
                    value={ytHashtags}
                    onChange={(event) => setYtHashtags(event.target.value)}
                  />
                </div>
              </div>

              <div className="card-subtle stack-sm publish-platform-col" data-testid="publish-panel-instagram">
                <div className="row-between">
                  <label style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={includeInstagram}
                      data-testid="publish-toggle-instagram"
                      onChange={(event) => {
                        setIncludeInstagram(event.target.checked);
                        setMissingPlatforms([]);
                      }}
                    />
                    Instagram Reels
                  </label>
                  <span className="badge">{igConn ? igConn.handle : "Lazy OAuth"}</span>
                </div>

                <div className="field">
                  <label htmlFor="publish-ig-title">Reels Hook / Title</label>
                  <input
                    id="publish-ig-title"
                    className="input"
                    data-testid="publish-instagram-title"
                    disabled={!includeInstagram}
                    value={igTitle}
                    onChange={(event) => setIgTitle(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="publish-ig-desc">Instagram Caption</label>
                  <textarea
                    id="publish-ig-desc"
                    rows={3}
                    className="input"
                    data-testid="publish-instagram-description"
                    disabled={!includeInstagram}
                    value={igDescription}
                    onChange={(event) => setIgDescription(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="publish-ig-tags">Instagram Hashtags</label>
                  <input
                    id="publish-ig-tags"
                    className="input"
                    data-testid="publish-instagram-hashtags"
                    disabled={!includeInstagram}
                    value={igHashtags}
                    onChange={(event) => setIgHashtags(event.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* Advisory posting-time suggestions & scheduling */}
            <div className="card-subtle stack-sm" data-testid="advisory-posting-times">
              <div className="row-between">
                <div className="stack-sm" style={{ gap: "2px" }}>
                  <strong style={{ fontSize: "0.9375rem" }}>Timing &amp; Scheduling</strong>
                  <span className="muted" style={{ fontSize: "0.8125rem" }}>
                    {prep.advisoryPostingTimes.advisoryNote}
                  </span>
                  {prep.workspace.postingSchedule ? (
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      Workspace rule ({prep.workspace.postingSchedule.timezone}):{" "}
                      {prep.workspace.postingSchedule.preferredDays.join(", ") || "Daily"} ·{" "}
                      {prep.workspace.postingSchedule.preferredTimes.join(", ") || "Flexible"}{" "}
                      {prep.workspace.postingSchedule.cadenceNote
                        ? `— ${prep.workspace.postingSchedule.cadenceNote}`
                        : ""}
                    </span>
                  ) : null}
                </div>

                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${publishMode === "publish" ? "btn-primary" : ""}`}
                    data-testid="publish-mode-publish"
                    onClick={() => setPublishMode("publish")}
                  >
                    Publish now
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${publishMode === "schedule" ? "btn-primary" : ""}`}
                    data-testid="publish-mode-schedule"
                    onClick={() => setPublishMode("schedule")}
                  >
                    Schedule
                  </button>
                </div>
              </div>

              {advisoryTimes.length > 0 ? (
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className="kv-label">Advisory times:</span>
                  {advisoryTimes.map((timeLabel) => (
                    <button
                      key={timeLabel}
                      type="button"
                      className={`btn btn-sm advisory-chip ${
                        selectedAdvisoryTime === timeLabel ? "btn-primary" : ""
                      }`}
                      data-testid={`advisory-time-chip-${timeLabel}`}
                      onClick={() => {
                        setPublishMode("schedule");
                        setSelectedAdvisoryTime(timeLabel);
                        setScheduleDateTime(toScheduleDateTimeFromUtcLabel(timeLabel));
                      }}
                    >
                      {timeLabel}
                    </button>
                  ))}
                </div>
              ) : null}

              {publishMode === "schedule" ? (
                <div className="field" style={{ maxWidth: "280px" }}>
                  <label htmlFor="publish-schedule-dt">Scheduled UTC date &amp; time</label>
                  <input
                    id="publish-schedule-dt"
                    type="datetime-local"
                    className="input"
                    data-testid="publish-schedule-input"
                    value={scheduleDateTime}
                    onChange={(event) => {
                      setScheduleDateTime(event.target.value);
                      setSelectedAdvisoryTime(null);
                    }}
                  />
                </div>
              ) : null}
            </div>

            {/* Lazy OAuth connection prompt when pressing Publish on an unconnected destination */}
            {missingPlatforms.length > 0 ? (
              <div
                className="card-subtle stack-sm"
                style={{ borderColor: "rgba(197, 250, 82, 0.55)" }}
                data-testid="lazy-oauth-prompt"
              >
                <strong>
                  Connect {missingPlatforms.map((p) => (p === "youtube" ? "YouTube Shorts" : "Instagram Reels")).join(" & ")} to{" "}
                  {prep.workspace.name}
                </strong>
                <p className="muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
                  Social accounts are connected on demand per client workspace so you never
                  post to the wrong creator channel. Authorize{" "}
                  <strong>{prep.workspace.creatorName || prep.workspace.name}</strong> to
                  complete publishing.
                </p>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="lazy-oauth-connect-btn"
                    disabled={connectingOauth}
                    onClick={() => void handleConnectLazilyAndPublish()}
                  >
                    {connectingOauth
                      ? "Connecting & publishing..."
                      : `Connect & ${publishMode === "schedule" ? "schedule" : "publish"} to ${prep.workspace.name}`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setMissingPlatforms([])}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {submitError ? (
              <p className="error-text" style={{ margin: 0 }}>
                {submitError}
              </p>
            ) : null}

            <div className="row-between">
              <span className="muted" style={{ fontSize: "0.8125rem" }}>
                TikTok publishing is not included at launch.
              </span>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="publish-submit-btn"
                disabled={submitting || connectingOauth || (!includeYouTube && !includeInstagram)}
                onClick={() => void handlePressPublish()}
              >
                {submitting ? "Publishing..." : primaryCtaLabel}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
