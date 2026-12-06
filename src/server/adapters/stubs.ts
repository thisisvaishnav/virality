import { randomUUID } from "node:crypto";
import type {
  BillingPort,
  Clock,
  EmailPort,
  JobCompleteEmailInput,
  MediaUploadInput,
  MediaUploadPort,
  MediaUploadResult,
  PublishedPostRecord,
  RenderClipInput,
  RenderClipOutput,
  RenderPort,
  SentEmail,
  SocialPublishPort,
  TranscriptionScoringInput,
  TranscriptionScoringPort,
  TranscriptionScoringResult,
  VerificationEmailInput,
  YouTubeMetadataPort,
  YouTubeMetadataResult
} from "./ports.js";
import type { SocialPlatform } from "../../shared/types.js";

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class MutableClock implements Clock {
  private currentMs: number;

  constructor(initial: Date | string = "2026-01-15T12:00:00.000Z") {
    this.currentMs = typeof initial === "string" ? Date.parse(initial) : initial.getTime();
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  set(date: Date | string): void {
    this.currentMs = typeof date === "string" ? Date.parse(date) : date.getTime();
  }

  advanceMs(ms: number): void {
    this.currentMs += ms;
  }

  advanceMinutes(minutes: number): void {
    this.advanceMs(minutes * 60_000);
  }

  advanceHours(hours: number): void {
    this.advanceMs(hours * 3_600_000);
  }

  advanceDays(days: number): void {
    this.advanceHours(days * 24);
  }

  advanceMonths(months: number): void {
    const next = new Date(this.currentMs);
    next.setUTCMonth(next.getUTCMonth() + months);
    this.currentMs = next.getTime();
  }
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
      return id.length >= 6 ? id : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      if (parsed.pathname === "/watch") {
        const v = parsed.searchParams.get("v");
        return v && v.length >= 6 ? v : null;
      }
      const parts = parsed.pathname.split("/").filter(Boolean);
      if ((parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") && parts[1]) {
        return parts[1];
      }
    }
    return null;
  } catch {
    return null;
  }
}

const YOUTUBE_FAILURE_FIXTURES: Record<
  string,
  { code: "private" | "deleted" | "region_restricted"; reason: string }
> = {
  private_vid: {
    code: "private",
    reason: "This YouTube video is private. Upload the video file directly to continue."
  },
  deleted_vid: {
    code: "deleted",
    reason: "This YouTube video was deleted or is no longer available. Upload the video file directly."
  },
  region_vid1: {
    code: "region_restricted",
    reason: "This YouTube video is region-restricted. Upload the video file directly to continue."
  }
};

export class StubYouTubeMetadataAdapter implements YouTubeMetadataPort {
  async inspectUrl(url: string): Promise<YouTubeMetadataResult> {
    const videoId = extractYouTubeVideoId(url);
    if (!videoId) {
      return {
        ok: false,
        code: "invalid_url",
        reason: "Enter a valid YouTube link (youtube.com/watch?v=..., youtu.be/..., or /shorts/...)."
      };
    }

    const failure = YOUTUBE_FAILURE_FIXTURES[videoId];
    if (failure) {
      return { ok: false, code: failure.code, reason: failure.reason };
    }

    const lower = videoId.toLowerCase();
    if (lower.includes("long")) {
      return {
        ok: true,
        videoId,
        title: "Founder Deep Dive: Building Multi-Client Clipping Ops (45m)",
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: 2700
      };
    }

    return {
      ok: true,
      videoId,
      title: "Creator Podcast Ep. 42: Retention Hooks & Short-Form Storytelling",
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      durationSec: 480
    };
  }
}

export class StubMediaUploadAdapter implements MediaUploadPort {
  async inspectUpload(input: MediaUploadInput): Promise<MediaUploadResult> {
    if (input.sizeBytes <= 0) {
      return {
        ok: false,
        code: "invalid_file",
        reason: "Uploaded file is empty."
      };
    }
    const lowerName = input.fileName.toLowerCase();
    const isSupported =
      lowerName.endsWith(".mp4") ||
      lowerName.endsWith(".mov") ||
      lowerName.endsWith(".webm") ||
      input.mimeType.startsWith("video/");
    if (!isSupported) {
      return {
        ok: false,
        code: "unsupported_format",
        reason: "Unsupported video format. Upload an MP4, MOV, or WebM file."
      };
    }
    return {
      ok: true,
      title: input.fileName.replace(/\.[^.]+$/, ""),
      durationSec: input.durationHintSec ?? 420,
      filePath: `/uploads/${randomUUID()}-${input.fileName}`
    };
  }
}

export class StubTranscriptionScoringAdapter implements TranscriptionScoringPort {
  async analyze(input: TranscriptionScoringInput): Promise<TranscriptionScoringResult> {
    const cues =
      input.cachedCues && input.cachedCues.length > 0
        ? input.cachedCues
        : [
            {
              startSec: input.timeframeStartSec,
              endSec: Math.min(input.timeframeEndSec, input.timeframeStartSec + 32),
              text: "Most creators lose viewers in the first three seconds because they start with throat-clearing instead of the stake."
            },
            {
              startSec: Math.min(input.timeframeEndSec - 1, input.timeframeStartSec + 45),
              endSec: Math.min(input.timeframeEndSec, input.timeframeStartSec + 80),
              text: "Here is the exact three-part turnaround that doubled retention across five client channels."
            }
          ];

    const isZeroQuality = input.youtubeVideoId === "zero_quality";
    if (isZeroQuality) {
      return {
        cues,
        candidates: [
          {
            startSec: input.timeframeStartSec,
            endSec: Math.min(input.timeframeEndSec, input.timeframeStartSec + 28),
            suggestedStartSec: null,
            suggestedEndSec: null,
            autoFixed: false,
            fixConfidence: "none",
            fixNote: null,
            summary: "Intro banter with low narrative stakes",
            oneLineReason: "Moderate opening energy, but lacks a clear standalone payoff.",
            weakTraitWarning: "Strong hook, weak context",
            overallScore: 42,
            strengthLabel: "weak",
            hookScore: 68,
            retentionScore: 40,
            emotionScore: 38,
            clarityScore: 32,
            trendScore: 35,
            isWeakerCandidate: true,
            transcriptExcerpt: cues[0]?.text ?? ""
          }
        ]
      };
    }

    const baseOffset = input.timeframeStartSec;
    const span = Math.max(30, input.timeframeEndSec - input.timeframeStartSec);
    const clipLen = Math.min(35, Math.max(20, Math.floor(span / 4)));

    const weightAdjust =
      input.clipType === "topic_clips"
        ? { hook: 84, clarity: 94, emotion: 78 }
        : input.clipType === "jokes_funny_moments"
          ? { hook: 86, clarity: 80, emotion: 95 }
          : { hook: 92, clarity: 86, emotion: 85 };

    return {
      cues,
      candidates: [
        {
          startSec: baseOffset + 5,
          endSec: Math.min(input.timeframeEndSec, baseOffset + 5 + clipLen),
          suggestedStartSec: baseOffset + 3,
          suggestedEndSec: Math.min(input.timeframeEndSec, baseOffset + 5 + clipLen),
          autoFixed: true,
          fixConfidence: "high",
          fixNote: "Auto-trimmed 2s of silence before the opening question.",
          summary: "Why the first 3 seconds determine short-form retention",
          oneLineReason: "Opens with a contrarian stake and resolves with a concrete takeaway.",
          weakTraitWarning: null,
          overallScore: 91,
          strengthLabel: "strong",
          hookScore: weightAdjust.hook,
          retentionScore: 90,
          emotionScore: weightAdjust.emotion,
          clarityScore: weightAdjust.clarity,
          trendScore: 88,
          isWeakerCandidate: false,
          transcriptExcerpt: cues[0]?.text ?? ""
        },
        {
          startSec: baseOffset + Math.min(45, Math.floor(span * 0.4)),
          endSec: Math.min(input.timeframeEndSec, baseOffset + Math.min(45, Math.floor(span * 0.4)) + clipLen),
          suggestedStartSec: null,
          suggestedEndSec: null,
          autoFixed: false,
          fixConfidence: "none",
          fixNote: null,
          summary: "Three-part client turnaround framework",
          oneLineReason: "Clear numbered structure holds attention through the payoff.",
          weakTraitWarning: null,
          overallScore: 85,
          strengthLabel: "strong",
          hookScore: 84,
          retentionScore: 86,
          emotionScore: weightAdjust.emotion - 4,
          clarityScore: weightAdjust.clarity,
          trendScore: 83,
          isWeakerCandidate: false,
          transcriptExcerpt: cues[1]?.text ?? cues[0]?.text ?? ""
        }
      ]
    };
  }
}

export class StubRenderAdapter implements RenderPort {
  private readonly failOnceSet = new Set<string>();
  private readonly failAlwaysSet = new Set<string>();

  failNextForClip(clipId: string): void {
    this.failOnceSet.add(clipId);
  }

  failAlwaysForClip(clipId: string): void {
    this.failAlwaysSet.add(clipId);
  }

  async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
    if (this.failAlwaysSet.has(input.clipId)) {
      return { ok: false, reason: "Simulated persistent render failure." };
    }
    if (this.failOnceSet.has(input.clipId)) {
      this.failOnceSet.delete(input.clipId);
      return { ok: false, reason: "Simulated transient render failure." };
    }

    const header = new TextEncoder().encode(
      `FTYP_MP4_STUB:${input.clipId}:${input.resolution}:${input.watermarked ? "wm" : "clean"}`
    );
    const vttLines = [
      "WEBVTT",
      "",
      ...input.captionCues.map(
        (cue, idx) =>
          `${idx + 1}\n00:00:${String(Math.floor(cue.startSec % 60)).padStart(2, "0")}.000 --> 00:00:${String(Math.floor(cue.endSec % 60)).padStart(2, "0")}.000\n${cue.text}\n`
      )
    ];

    return {
      ok: true,
      mediaBytes: header,
      vttContent: vttLines.join("\n")
    };
  }
}

export class StubEmailAdapter implements EmailPort {
  private readonly _outbox: SentEmail[] = [];
  private readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  get outbox(): readonly SentEmail[] {
    return this._outbox;
  }

  clear(): void {
    this._outbox.length = 0;
  }

  async sendVerificationEmail(input: VerificationEmailInput): Promise<void> {
    this._outbox.push({
      id: randomUUID(),
      kind: "verification",
      to: input.to,
      subject: "Verify your email to start clipping with Virality",
      text: `Confirm your email by opening ${input.verifyUrl}`,
      token: input.token,
      verifyUrl: input.verifyUrl,
      pendingSourceUrl: input.pendingSourceUrl,
      sentAt: this.clock.now().toISOString()
    });
  }

  async sendJobCompleteEmail(input: JobCompleteEmailInput): Promise<void> {
    this._outbox.push({
      id: randomUUID(),
      kind: "job_complete",
      to: input.to,
      subject: `Your clips for "${input.projectTitle}" are ready`,
      text: `${input.clipCount} clips are ready to review at ${input.projectUrl}`,
      projectId: input.projectId,
      projectUrl: input.projectUrl,
      sentAt: this.clock.now().toISOString()
    });
  }
}

export class StubSocialPublishAdapter implements SocialPublishPort {
  private readonly _publishedPosts: PublishedPostRecord[] = [];
  private readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  get publishedPosts(): readonly PublishedPostRecord[] {
    return this._publishedPosts;
  }

  async connectAccount(input: {
    workspaceId: string;
    platform: SocialPlatform;
    accountLabel?: string;
    handle?: string;
  }) {
    const label =
      input.accountLabel ??
      (input.platform === "youtube" ? "YouTube Shorts Channel" : "Instagram Reels Account");
    const handle =
      input.handle ?? (input.platform === "youtube" ? "@creator_shorts" : "@creator.reels");
    return {
      platform: input.platform,
      accountLabel: label,
      handle,
      oauthTokenRef: `stub-oauth-${input.platform}-${randomUUID()}`
    };
  }

  async suggestCopy(input: {
    clipTitle: string;
    transcriptExcerpt: string;
    platform: SocialPlatform;
  }) {
    if (input.platform === "youtube") {
      return {
        title: `${input.clipTitle} #Shorts`,
        description: `${input.transcriptExcerpt}\n\nWatch the full breakdown.`,
        hashtags: ["#Shorts", "#CreatorTips", "#ShortForm"]
      };
    }
    return {
      title: input.clipTitle,
      description: `${input.transcriptExcerpt} — Save this for your next edit.`,
      hashtags: ["#Reels", "#ContentStrategy", "#VideoEditing"]
    };
  }

  async publishPost(input: {
    workspaceId: string;
    clipId: string;
    platform: SocialPlatform;
    destinationLabel: string;
    title: string;
    description: string;
    hashtags: string[];
    scheduledFor: string | null;
  }) {
    const externalPostId = `${input.platform}_${randomUUID().slice(0, 8)}`;
    const publishedAt = input.scheduledFor ?? this.clock.now().toISOString();
    this._publishedPosts.push({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      clipId: input.clipId,
      platform: input.platform,
      destinationLabel: input.destinationLabel,
      title: input.title,
      description: input.description,
      hashtags: input.hashtags,
      scheduledFor: input.scheduledFor,
      publishedAt,
      externalPostId
    });
    return { externalPostId, publishedAt };
  }

  async getOptimalPostingTimes() {
    return ["11:30 UTC", "16:00 UTC", "19:30 UTC"];
  }
}

export class StubBillingAdapter implements BillingPort {
  async checkoutPlan() {
    return { ok: true as const, subscriptionRef: `sub_${randomUUID().slice(0, 8)}` };
  }

  async purchaseTopup() {
    return { ok: true as const, paymentRef: `pay_${randomUUID().slice(0, 8)}` };
  }

  async addExtraSeats() {
    return { ok: true as const, paymentRef: `seat_${randomUUID().slice(0, 8)}` };
  }
}
