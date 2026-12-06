import { randomUUID } from "node:crypto";
import { AppError } from "../services/errors.js";
import type {
  AuthAdminPort,
  AuthAdminUser,
  BillingPort,
  Clock,
  EmailPort,
  InviteAuthUserInput,
  JobCompleteEmailInput,
  JwtVerifier,
  MediaUploadInput,
  MediaUploadPort,
  MediaUploadResult,
  PasswordResetEmailInput,
  PublishedPostRecord,
  RenderClipInput,
  RenderClipOutput,
  RenderPort,
  SentEmail,
  SocialConnectionAlertEmailInput,
  SocialPublishPort,
  TeamInviteEmailInput,
  TranscriptionScoringInput,
  TranscriptionScoringPort,
  TranscriptionScoringResult,
  VerificationEmailInput,
  VerifiedJwtClaims,
  YouTubeMetadataPort,
  YouTubeMetadataResult
} from "./ports.js";
import type { ClipType, SocialPlatform } from "../../shared/types.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";

export { extractYouTubeVideoId };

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

export interface ClipTypeWeightProfile {
  hook: number;
  retention: number;
  emotion: number;
  clarity: number;
  trend: number;
}

export const CLIP_TYPE_WEIGHTS: Record<ClipType, ClipTypeWeightProfile> = {
  viral_clips: { hook: 0.28, retention: 0.28, emotion: 0.16, clarity: 0.14, trend: 0.14 },
  memorable_phrases: { hook: 0.25, retention: 0.13, emotion: 0.22, clarity: 0.28, trend: 0.12 },
  topic_clips: { hook: 0.12, retention: 0.28, emotion: 0.08, clarity: 0.42, trend: 0.10 },
  jokes_funny_moments: { hook: 0.22, retention: 0.24, emotion: 0.40, clarity: 0.06, trend: 0.08 }
};

function computeWeightedScore(
  sub: { hook: number; retention: number; emotion: number; clarity: number; trend: number },
  clipType: ClipType
): number {
  const w = CLIP_TYPE_WEIGHTS[clipType];
  return Math.round(
    sub.hook * w.hook +
      sub.retention * w.retention +
      sub.emotion * w.emotion +
      sub.clarity * w.clarity +
      sub.trend * w.trend
  );
}

function strengthFromScore(score: number): "strong" | "medium" | "weak" {
  if (score >= 80) return "strong";
  if (score >= 65) return "medium";
  return "weak";
}

export class StubTranscriptionScoringAdapter implements TranscriptionScoringPort {
  async analyze(input: TranscriptionScoringInput): Promise<TranscriptionScoringResult> {
    const start = Math.max(0, input.timeframeStartSec);
    const end = Math.max(start + 30, input.timeframeEndSec);
    const span = Math.max(30, end - start);

    const cues =
      input.cachedCues && input.cachedCues.length > 0
        ? input.cachedCues
        : [
            {
              startSec: start,
              endSec: Math.min(end, start + 38),
              text: "Most creators lose viewers in the first three seconds because they start with throat-clearing instead of the stake."
            },
            {
              startSec: Math.min(end - 5, start + Math.floor(span * 0.18)),
              endSec: Math.min(end, start + Math.floor(span * 0.18) + 34),
              text: "Wait—did you actually charge the client for the microphone echo? Everyone in the studio lost it right there."
            },
            {
              startSec: Math.min(end - 5, start + Math.floor(span * 0.36)),
              endSec: Math.min(end, start + Math.floor(span * 0.36) + 42),
              text: "Here is the exact three-step client onboarding workflow: audit retention, lock brand presets, then batch weekly review."
            },
            {
              startSec: Math.min(end - 5, start + Math.floor(span * 0.56)),
              endSec: Math.min(end, start + Math.floor(span * 0.56) + 28),
              text: "Speed without judgment just scales noise. One sharp 30-second cut beats twenty filler uploads."
            },
            {
              startSec: Math.min(end - 5, start + Math.floor(span * 0.74)),
              endSec: Math.min(end, start + Math.floor(span * 0.74) + 32),
              text: "When we tightened the intro pacing on Tuesdays, completion jumped noticeably across client feeds."
            },
            {
              startSec: Math.min(end - 5, start + Math.floor(span * 0.88)),
              endSec: Math.min(end, start + Math.floor(span * 0.88) + 25),
              text: "Whoa, nobody expected that reaction—wait, what were we actually talking about before the cut?"
            }
          ];

    const videoKey = `${input.youtubeVideoId ?? ""} ${input.title}`.toLowerCase();

    if (videoKey.includes("zero_quality")) {
      return {
        cues,
        candidates: [
          {
            startSec: start + 4,
            endSec: Math.min(end, start + 32),
            suggestedStartSec: null,
            suggestedEndSec: null,
            autoFixed: false,
            fixConfidence: "none",
            fixNote: null,
            summary: "Opening mic check with loud reaction",
            oneLineReason: "High initial hook energy, but lacks standalone context or payoff.",
            weakTraitWarning: "Strong hook, weak context",
            overallScore: 46,
            strengthLabel: "weak",
            hookScore: 76,
            retentionScore: 42,
            emotionScore: 52,
            clarityScore: 28,
            trendScore: 36,
            isWeakerCandidate: true,
            transcriptExcerpt: cues[0]?.text ?? ""
          },
          {
            startSec: Math.min(end - 22, start + Math.floor(span * 0.45)),
            endSec: Math.min(end, start + Math.floor(span * 0.45) + 22),
            suggestedStartSec: null,
            suggestedEndSec: null,
            autoFixed: false,
            fixConfidence: "none",
            fixNote: null,
            summary: "Mid-episode housekeeping tangent",
            oneLineReason: "Low retention pacing and missing self-contained framing.",
            weakTraitWarning: "Moderate clarity, weak retention",
            overallScore: 41,
            strengthLabel: "weak",
            hookScore: 34,
            retentionScore: 36,
            emotionScore: 35,
            clarityScore: 56,
            trendScore: 38,
            isWeakerCandidate: true,
            transcriptExcerpt: cues[1]?.text ?? cues[0]?.text ?? ""
          }
        ]
      };
    }

    if (videoKey.includes("sparse_quality")) {
      const sparseItems = [
        {
          offset: 8,
          len: 32,
          summary: "First-three-seconds retention breakdown",
          oneLineReason: "Strong hook and crisp takeaway without filler.",
          sub: { hook: 92, retention: 88, emotion: 80, clarity: 85, trend: 84 },
          excerpt: cues[0]?.text ?? ""
        },
        {
          offset: Math.min(span - 35, Math.floor(span * 0.4)),
          len: 34,
          summary: "Three-step client onboarding playbook",
          oneLineReason: "Self-contained framework with clear step transitions.",
          sub: { hook: 80, retention: 84, emotion: 72, clarity: 90, trend: 76 },
          excerpt: cues[2]?.text ?? cues[0]?.text ?? ""
        }
      ];

      return {
        cues,
        candidates: sparseItems.map((item) => {
          const overallScore = computeWeightedScore(item.sub, input.clipType);
          return {
            startSec: start + item.offset,
            endSec: Math.min(end, start + item.offset + item.len),
            suggestedStartSec: null,
            suggestedEndSec: null,
            autoFixed: false,
            fixConfidence: "none" as const,
            fixNote: null,
            summary: item.summary,
            oneLineReason: item.oneLineReason,
            weakTraitWarning: null,
            overallScore,
            strengthLabel: strengthFromScore(overallScore),
            hookScore: item.sub.hook,
            retentionScore: item.sub.retention,
            emotionScore: item.sub.emotion,
            clarityScore: item.sub.clarity,
            trendScore: item.sub.trend,
            isWeakerCandidate: false,
            transcriptExcerpt: item.excerpt
          };
        })
      };
    }

    if (videoKey.includes("many_candidates") || videoKey.includes("long_vid") || span >= 1200) {
      const generated = Array.from({ length: 26 }, (_, index) => {
        const segStart = Math.min(end - 25, start + index * Math.max(25, Math.floor(span / 27)));
        const segEnd = Math.min(end, segStart + Math.min(36, Math.max(20, input.durationMaxSec - 10)));
        const sub = {
          hook: Math.max(70, 96 - index),
          retention: Math.max(70, 94 - (index % 7) * 2),
          emotion: Math.max(68, 90 - (index % 5) * 3),
          clarity: Math.max(72, 92 - (index % 6) * 2),
          trend: Math.max(68, 91 - (index % 4) * 3)
        };
        const overallScore = computeWeightedScore(sub, input.clipType);
        return {
          startSec: segStart,
          endSec: segEnd,
          suggestedStartSec: null,
          suggestedEndSec: null,
          autoFixed: index === 0,
          fixConfidence: index === 0 ? ("high" as const) : ("none" as const),
          fixNote: index === 0 ? "Auto-trimmed 2s of dead air before the opening question." : null,
          summary: `High-retention moment #${index + 1}`,
          oneLineReason: `Strong ${input.clipType.replace(/_/g, " ")} signal with clear pacing through the payoff.`,
          weakTraitWarning: null,
          overallScore,
          strengthLabel: strengthFromScore(overallScore),
          hookScore: sub.hook,
          retentionScore: sub.retention,
          emotionScore: sub.emotion,
          clarityScore: sub.clarity,
          trendScore: sub.trend,
          isWeakerCandidate: false,
          transcriptExcerpt: cues[index % cues.length]?.text ?? cues[0]?.text ?? ""
        };
      });

      return { cues, candidates: generated };
    }

    // Standard multi-signal fixture: each launch clipType prioritizes a distinct segment #1
    const baseClipLen = Math.min(
      Math.max(20, input.durationMinSec),
      Math.min(42, Math.max(22, Math.floor(span / 5)))
    );

    const archetypes = [
      {
        startOffset: 6,
        len: baseClipLen,
        suggestedStartSec: null,
        suggestedEndSec: null,
        autoFixed: true,
        fixConfidence: "high" as const,
        fixNote: "Auto-trimmed 2s of silence before the opening hook.",
        summary: "Why the first 3 seconds decide short-form retention",
        oneLineReason: "Opens with a contrarian hook, tight retention arc, and high trend relevance.",
        weakTraitWarning: null,
        sub: { hook: 96, retention: 93, emotion: 76, clarity: 72, trend: 96 },
        excerpt: cues[0]?.text ?? ""
      },
      {
        startOffset: Math.min(span - baseClipLen - 2, Math.floor(span * 0.18)),
        len: baseClipLen,
        suggestedStartSec: null,
        suggestedEndSec: null,
        autoFixed: false,
        fixConfidence: "none" as const,
        fixNote: null,
        summary: "Studio mic echo punchline & unexpected laugh",
        oneLineReason: "Sharp comedic escalation with strong emotional spike at the punchline beat.",
        weakTraitWarning: null,
        sub: { hook: 88, retention: 86, emotion: 98, clarity: 56, trend: 72 },
        excerpt: cues[1]?.text ?? cues[0]?.text ?? ""
      },
      {
        startOffset: Math.min(span - baseClipLen - 4, Math.floor(span * 0.36)),
        len: Math.min(baseClipLen + 6, Math.max(24, span - Math.floor(span * 0.36))),
        suggestedStartSec: Math.min(span - baseClipLen - 4, Math.floor(span * 0.36)) + start,
        suggestedEndSec: Math.min(
          end,
          start + Math.min(span - baseClipLen - 4, Math.floor(span * 0.36)) + baseClipLen + 10
        ),
        autoFixed: false,
        fixConfidence: "low" as const,
        fixNote: "Suggested extending out-point by 4s to capture the closing step summary.",
        summary: "Three-step client onboarding workflow breakdown",
        oneLineReason: "Self-contained topic explanation with structured step-by-step clarity.",
        weakTraitWarning: null,
        sub: { hook: 72, retention: 90, emotion: 60, clarity: 98, trend: 74 },
        excerpt: cues[2]?.text ?? cues[0]?.text ?? ""
      },
      {
        startOffset: Math.min(span - baseClipLen - 2, Math.floor(span * 0.56)),
        len: baseClipLen,
        suggestedStartSec: null,
        suggestedEndSec: null,
        autoFixed: false,
        fixConfidence: "none" as const,
        fixNote: null,
        summary: "Speed without judgment just scales noise",
        oneLineReason: "Crisp, quotable phrasing with high clarity and immediate shareability.",
        weakTraitWarning: null,
        sub: { hook: 92, retention: 70, emotion: 88, clarity: 92, trend: 78 },
        excerpt: cues[3]?.text ?? cues[0]?.text ?? ""
      },
      {
        startOffset: Math.min(span - baseClipLen - 2, Math.floor(span * 0.74)),
        len: baseClipLen,
        suggestedStartSec: null,
        suggestedEndSec: null,
        autoFixed: false,
        fixConfidence: "none" as const,
        fixNote: null,
        summary: "Tuesday pacing tweak observation",
        oneLineReason: "Steady mid-video retention with clear context for niche clippers.",
        weakTraitWarning: null,
        sub: { hook: 76, retention: 73, emotion: 68, clarity: 72, trend: 66 },
        excerpt: cues[4]?.text ?? cues[0]?.text ?? ""
      },
      {
        startOffset: Math.min(span - 22, Math.floor(span * 0.88)),
        len: 20,
        suggestedStartSec: null,
        suggestedEndSec: null,
        autoFixed: false,
        fixConfidence: "none" as const,
        fixNote: null,
        summary: "Cold-open reaction without setup context",
        oneLineReason: "Strong initial surprise hook, though viewers lack setup context.",
        weakTraitWarning: "Strong hook, weak context",
        sub: { hook: 88, retention: 54, emotion: 58, clarity: 42, trend: 55 },
        excerpt: cues[5]?.text ?? cues[0]?.text ?? ""
      }
    ];

    const candidates = archetypes.map((item) => {
      const segStart = Math.max(start, start + item.startOffset);
      const segEnd = Math.min(end, Math.max(segStart + 10, segStart + item.len));
      const overallScore = computeWeightedScore(item.sub, input.clipType);
      return {
        startSec: segStart,
        endSec: segEnd,
        suggestedStartSec: item.suggestedStartSec,
        suggestedEndSec: item.suggestedEndSec,
        autoFixed: item.autoFixed,
        fixConfidence: item.fixConfidence,
        fixNote: item.fixNote,
        summary: item.summary,
        oneLineReason: item.oneLineReason,
        weakTraitWarning: item.weakTraitWarning,
        overallScore,
        strengthLabel: strengthFromScore(overallScore),
        hookScore: item.sub.hook,
        retentionScore: item.sub.retention,
        emotionScore: item.sub.emotion,
        clarityScore: item.sub.clarity,
        trendScore: item.sub.trend,
        isWeakerCandidate: false,
        transcriptExcerpt: item.excerpt
      };
    });

    return { cues, candidates };
  }
}

export class StubRenderAdapter implements RenderPort {
  private readonly failOnceSet = new Set<string>();
  private readonly failAlwaysSet = new Set<string>();
  private readonly delayById = new Map<string, number>();

  failNextForClip(clipOrMomentId: string): void {
    this.failOnceSet.add(clipOrMomentId);
  }

  failAlwaysForClip(clipOrMomentId: string): void {
    this.failAlwaysSet.add(clipOrMomentId);
  }

  clearFailuresForClip(clipOrMomentId: string): void {
    this.failOnceSet.delete(clipOrMomentId);
    this.failAlwaysSet.delete(clipOrMomentId);
  }

  setDelayForClip(clipOrMomentId: string, delayMs: number): void {
    this.delayById.set(clipOrMomentId, delayMs);
  }

  async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
    const keys = [input.clipId, input.momentId ?? ""].filter(Boolean);
    for (const key of keys) {
      const delay = this.delayById.get(key);
      if (delay && delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    for (const key of keys) {
      if (this.failAlwaysSet.has(key)) {
        return { ok: false, reason: "Simulated persistent render failure." };
      }
    }

    for (const key of keys) {
      if (this.failOnceSet.has(key)) {
        this.failOnceSet.delete(key);
        return { ok: false, reason: "Simulated transient render failure." };
      }
    }

    const metadataPayload = JSON.stringify({
      clipId: input.clipId,
      momentId: input.momentId ?? null,
      resolution: input.resolution,
      watermarked: input.watermarked,
      aspectRatio: input.aspectRatio,
      startSec: input.startSec,
      endSec: input.endSec,
      cropOffsetX: input.cropOffsetX,
      appearance: input.appearance ?? null,
      captionCount: input.captionCues.length
    });
    const encoder = new TextEncoder();
    const metaBytes = encoder.encode(`VIRALITY_MP4:${metadataPayload}`);

    // Valid ISO BMFF ftyp box (24 bytes) + free box containing deterministic metadata
    const ftypBox = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, // size = 24
      0x66, 0x74, 0x79, 0x70, // 'ftyp'
      0x69, 0x73, 0x6f, 0x6d, // 'isom'
      0x00, 0x00, 0x02, 0x00, // minor version
      0x69, 0x73, 0x6f, 0x6d, // 'isom'
      0x6d, 0x70, 0x34, 0x31  // 'mp41'
    ]);
    const freeSize = 8 + metaBytes.byteLength;
    const freeBox = new Uint8Array(freeSize);
    const view = new DataView(freeBox.buffer);
    view.setUint32(0, freeSize, false);
    freeBox.set([0x66, 0x72, 0x65, 0x65], 4); // 'free'
    freeBox.set(metaBytes, 8);

    const mediaBytes = new Uint8Array(ftypBox.byteLength + freeBox.byteLength);
    mediaBytes.set(ftypBox, 0);
    mediaBytes.set(freeBox, ftypBox.byteLength);

    const formatVttTime = (sec: number) => {
      const clamped = Math.max(0, sec);
      const hrs = Math.floor(clamped / 3600);
      const mins = Math.floor((clamped % 3600) / 60);
      const secs = Math.floor(clamped % 60);
      const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
      return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(
        secs
      ).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
    };

    const vttLines = [
      "WEBVTT",
      "",
      ...input.captionCues.map(
        (cue, idx) =>
          `${idx + 1}\n${formatVttTime(cue.startSec)} --> ${formatVttTime(
            cue.endSec
          )}\n${cue.text}\n`
      )
    ];

    return {
      ok: true,
      mediaBytes,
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

  async sendTeamInviteEmail(input: TeamInviteEmailInput): Promise<void> {
    this._outbox.push({
      id: randomUUID(),
      kind: "team_invite",
      to: input.to,
      subject: `${input.invitedByEmail} invited you to collaborate on Virality`,
      text: `Accept your team invite for ${input.memberName} at ${input.inviteUrl} (expires ${input.expiresAt})`,
      token: input.token,
      inviteUrl: input.inviteUrl,
      memberName: input.memberName,
      invitedByEmail: input.invitedByEmail,
      expiresAt: input.expiresAt,
      sentAt: this.clock.now().toISOString()
    });
  }

  async sendSocialConnectionAlertEmail(input: SocialConnectionAlertEmailInput): Promise<void> {
    this._outbox.push({
      id: randomUUID(),
      kind: "social_connection_alert",
      to: input.to,
      subject: `Social destination ${input.action} on "${input.workspaceName}"`,
      text: `${input.actorEmail} ${input.action} ${input.platform} on workspace "${input.workspaceName}".`,
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      platform: input.platform,
      action: input.action,
      actorEmail: input.actorEmail,
      actorSeatId: input.actorSeatId,
      sentAt: this.clock.now().toISOString()
    });
  }

  async sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void> {
    this._outbox.push({
      id: randomUUID(),
      kind: "password_reset",
      to: input.to,
      subject: "Reset your Virality password",
      text: `Reset your password by opening ${input.resetUrl}`,
      token: input.token,
      resetUrl: input.resetUrl,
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

export class StubJwtVerifier implements JwtVerifier {
  private readonly tokens = new Map<string, VerifiedJwtClaims>();

  registerToken(
    token: string,
    claims: { authUserId: string; email?: string | null; emailVerified?: boolean }
  ): void {
    this.tokens.set(token, {
      authUserId: claims.authUserId,
      email: claims.email ? claims.email.trim().toLowerCase() : null,
      emailVerified: claims.emailVerified ?? true
    });
  }

  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  clear(): void {
    this.tokens.clear();
  }

  async verify(token: string): Promise<VerifiedJwtClaims> {
    const claims = this.tokens.get(token);
    if (!claims) {
      throw new Error("Invalid or expired JWT.");
    }
    return claims;
  }
}

export interface StubInviteRecord extends InviteAuthUserInput {
  userId: string;
  sentAt: string;
}

export interface StubAuthAdminOptions {
  onUserCreated?: (user: AuthAdminUser) => Promise<void> | void;
  onUserDeleted?: (authUserId: string) => Promise<void> | void;
}

export class StubAuthAdminAdapter implements AuthAdminPort {
  private readonly usersById = new Map<string, AuthAdminUser>();
  private readonly _invites: StubInviteRecord[] = [];
  private readonly clock: Clock;
  private readonly options: StubAuthAdminOptions;

  constructor(clock: Clock = new SystemClock(), options: StubAuthAdminOptions = {}) {
    this.clock = clock;
    this.options = options;
  }

  get invites(): readonly StubInviteRecord[] {
    return this._invites;
  }

  seedUser(input: {
    id?: string;
    email: string;
    emailConfirmedAt?: string | null;
    invitedAt?: string | null;
    createdAt?: string;
  }): AuthAdminUser {
    const nowIso = this.clock.now().toISOString();
    const user: AuthAdminUser = {
      id: input.id ?? randomUUID(),
      email: input.email.trim().toLowerCase(),
      emailConfirmedAt: input.emailConfirmedAt === undefined ? nowIso : input.emailConfirmedAt,
      invitedAt: input.invitedAt ?? null,
      createdAt: input.createdAt ?? nowIso
    };
    this.usersById.set(user.id, user);
    return user;
  }

  async getUserById(authUserId: string): Promise<AuthAdminUser | null> {
    return this.usersById.get(authUserId) ?? null;
  }

  async findUserByEmail(email: string): Promise<AuthAdminUser | null> {
    const normalized = email.trim().toLowerCase();
    for (const user of this.usersById.values()) {
      if (user.email === normalized) {
        return user;
      }
    }
    return null;
  }

  async inviteUserByEmail(input: InviteAuthUserInput): Promise<AuthAdminUser> {
    const normalized = input.email.trim().toLowerCase();
    const nowIso = this.clock.now().toISOString();
    const existing = await this.findUserByEmail(normalized);
    if (existing) {
      if (existing.emailConfirmedAt !== null) {
        throw new AppError(
          409,
          "EMAIL_OR_SEAT_UNAVAILABLE",
          "Unable to send an invite to this email address."
        );
      }
      const updated: AuthAdminUser = {
        ...existing,
        invitedAt: nowIso
      };
      this.usersById.set(updated.id, updated);
      this._invites.push({
        ...input,
        email: normalized,
        userId: updated.id,
        sentAt: nowIso
      });
      return updated;
    }

    const user = this.seedUser({
      email: normalized,
      emailConfirmedAt: null,
      invitedAt: nowIso,
      createdAt: nowIso
    });
    await this.options.onUserCreated?.(user);
    this._invites.push({
      ...input,
      email: normalized,
      userId: user.id,
      sentAt: nowIso
    });
    return user;
  }

  async deleteUser(authUserId: string): Promise<void> {
    this.usersById.delete(authUserId);
    await this.options.onUserDeleted?.(authUserId);
  }
}
