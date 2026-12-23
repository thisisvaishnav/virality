import type { BackgroundLayout } from "./background-layout.js";
import type {
  AspectRatio,
  BillingInterval,
  ClipAppearanceDto,
  ClipResolution,
  ClipType,
  FramingTemplateV1,
  FramingWarning,
  PlanTier,
  QualityMode,
  SocialPlatform
} from "../../shared/types.js";

export interface Clock {
  now(): Date;
}

export type YouTubeFailureCode =
  | "invalid_url"
  | "not_permitted"
  | "private"
  | "deleted"
  | "region_restricted"
  | "metadata_unavailable"
  | "provider_access_rejected"
  | "provider_temporary_outage"
  | "provider_network_failure"
  | "unsupported_video";

export type YouTubeMetadataResult =
  | {
      ok: true;
      videoId: string;
      title: string;
      thumbnailUrl: string;
      durationSec: number;
    }
  | {
      ok: false;
      code: YouTubeFailureCode;
      reason: string;
    };

export interface YouTubeMetadataPort {
  inspectUrl(url: string): Promise<YouTubeMetadataResult>;
  captions?(videoId: string, language: string): Promise<TranscriptCue[]>;
  supports4k?(videoId: string): Promise<boolean>;
  /** Acquire a public recording into private storage, only after workspace authorization. */
  acquireMedia?(videoId: string, signal?: AbortSignal): Promise<MediaUploadResult>;
}

export interface YouTubeSourcePermission {
  isVideoPermitted(videoId: string): Promise<boolean>;
}

export interface StagedYouTubeIngest {
  /** Explicit native section provider: public metadata, no full-video storage. */
  publicSections?: true;
  /** Optional alternative identity for explicitly trusted publisher URLs. */
  resolveSourceUrl?(url: URL): { videoId: string; canonicalUrl: string } | null;
  metadata: Pick<YouTubeMetadataPort, "inspectUrl">;
  permission: YouTubeSourcePermission;
  captions?: YouTubeCaptionsPort;
  audio?: YouTubeAudioTranscriptionPort;
}

export interface AuthorizedYouTubeSource {
  kind: "youtube";
  videoId: string;
  durationSec: number;
}

export interface MediaUploadInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationHintSec?: number;
  file?: Blob;
  original?: { body: ReadableStream<Uint8Array>; signal: AbortSignal };
}

export type MediaUploadResult =
  | {
      ok: true;
      title: string;
      durationSec: number;
      filePath: string;
    }
  | {
      ok: false;
      code: "invalid_file" | "unsupported_format" | "original_busy" | "insufficient_storage";
      reason: string;
    };

export interface MediaUploadPort {
  readonly maxBytes?: number;
  readonly maxOriginalBytes?: number;
  exists?(filePath: string): Promise<boolean>;
  remove?(filePath: string): Promise<void>;
  /** Optional server-internal resolver for authorized HTTP Range preview streaming. */
  resolvePreviewPath?(filePath: string): Promise<{ path: string; sizeBytes: number; contentType: string } | null>;
  inspectUpload(input: MediaUploadInput): Promise<MediaUploadResult>;
}

export interface TranscriptCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TranscriptInterval {
  startSec: number;
  endSec: number;
  cues: TranscriptCue[];
}

export interface YouTubeCaptionsPort {
  /** Return only verified coverage, including explicitly known silence. Omit unknown intervals. */
  getCaptions(input: { videoId: string; language: string; signal?: AbortSignal }): Promise<{
    language: string;
    intervals: TranscriptInterval[];
  } | null>;
}

export type TranscriptWindow = Pick<TranscriptInterval, "startSec" | "endSec">;

export interface YouTubeAudioTranscriptionPort {
  transcribe(input: {
    source: AuthorizedYouTubeSource;
    sourceId: string;
    language: string;
    windows: TranscriptWindow[];
    signal?: AbortSignal;
    onProgress?: (fraction: number) => Promise<void>;
  }): Promise<TranscriptInterval[]>;
}

export interface ScoredCandidate {
  startSec: number;
  endSec: number;
  suggestedStartSec: number | null;
  suggestedEndSec: number | null;
  autoFixed: boolean;
  fixConfidence: "high" | "low" | "none";
  fixNote: string | null;
  summary: string;
  oneLineReason: string;
  weakTraitWarning: string | null;
  overallScore: number;
  strengthLabel: "strong" | "medium" | "weak";
  hookScore: number;
  retentionScore: number;
  emotionScore: number;
  clarityScore: number;
  trendScore: number;
  isWeakerCandidate: boolean;
  transcriptExcerpt: string;
}

export interface TranscriptionScoringInput {
  sourceId: string;
  accountId?: string;
  workspaceId?: string;
  youtubeVideoId: string | null;
  title: string;
  timeframeStartSec: number;
  timeframeEndSec: number;
  clipType: ClipType;
  qualityMode: QualityMode;
  language: string;
  durationMode: "auto" | "custom";
  durationMinSec: number;
  durationMaxSec: number;
  cachedCues?: TranscriptCue[];
  /** Internal, already authorized, complete transcript on the original timeline. */
  youtubeTranscript?: { durationSec: number; cues: TranscriptCue[] };
  signal?: AbortSignal;
  onProgress?: (fraction: number) => Promise<void>;
}

export interface TranscriptionScoringResult {
  cues: TranscriptCue[];
  candidates: ScoredCandidate[];
}

export interface TranscriptionScoringPort {
  readonly supportsYouTubeTranscripts?: boolean;
  analyze(input: TranscriptionScoringInput): Promise<TranscriptionScoringResult>;
}

export interface YouTubeRenderAccess {
  sourceId: string;
  accountId: string;
  workspaceId: string;
  videoId: string;
}

export const SOURCE_REFERENCE_FRAME_MAX_BYTES = 256 * 1024;

export type SourceFrameInput = Omit<YouTubeRenderAccess, "videoId"> & {
  durationSec: number;
  timestampSec: number;
  signal: AbortSignal;
} & ({ kind: "upload" } | { kind: "youtube"; videoId: string });

export type SourceFramePort = (input: SourceFrameInput) => Promise<
  | { ok: true; bytes: Uint8Array; timestampSec: number }
  | { ok: false; code: "unavailable" | "retryable" }
>;

export interface YouTubeRenderSegment {
  path: string;
  inputFormat: "mov" | "matroska";
  sourceTimeAtLocalZeroSec: number;
  durationSec: number;
  /** Exact, watermarked H.264/AAC preview encoded during acquisition. */
  previewPrepared?: true;
  dispose(): Promise<void>;
}

export type YouTubeSectionFetcher = (input: YouTubeRenderAccess & {
  startSec: number; endSec: number; language: string; desiredResolution?: 480 | 720 | 1080 | 2160;
  signal?: AbortSignal; tempRoot?: string; lockFds?: readonly number[];
  maxInputBytes?: number; timeoutMs?: number; onTransferRetry?: () => Promise<void>;
  purpose?: "preview";
}) => Promise<YouTubeRenderSegment>;

export interface YouTubeSegmentRenderPort {
  authorize(input: YouTubeRenderAccess): Promise<boolean>;
  fetch(input: YouTubeRenderAccess & {
    startSec: number;
    endSec: number;
    language: string;
    resolution: ClipResolution;
    signal?: AbortSignal;
    tempRoot?: string;
    lockFds?: readonly number[];
    onTransferRetry?: () => Promise<void>;
  }): Promise<YouTubeRenderSegment>;
}

export interface RenderClipInput {
  clipId: string;
  momentId?: string | null;
  sourceId: string;
  accountId?: string;
  workspaceId?: string;
  title: string;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  resolution: ClipResolution;
  watermarked: boolean;
  captionCues: TranscriptCue[];
  cropOffsetX: number;
  appearance?: ClipAppearanceDto;
  /** Validated, immutable snapshot of effective framing for this render. */
  framing?: FramingTemplateV1;
  background?: BackgroundLayout;
  captionEnabled?: boolean;
  bannerEnabled?: boolean;
  bannerText?: string | null;
  /** Server-owned source descriptor. Clip boundaries and cues stay in source time. */
  youtubeSource?: { videoId: string; language: string };
  signal?: AbortSignal;
  onTransferRetry?: () => Promise<void>;
}

export type RenderClipOutput =
  | {
      ok: true;
      mediaBytes: Uint8Array;
      vttContent: string;
      framingWarnings?: FramingWarning[];
    }
  | {
      ok: false;
      reason: string;
      retryable?: boolean;
    };

export type YouTubePreviewInput = YouTubeRenderAccess & {
  startSec: number;
  endSec: number;
  language: string;
  signal: AbortSignal;
};
export type StoredMomentPreviewInput = Omit<YouTubePreviewInput, "videoId">;
export type YouTubePreviewResult =
  | { ok: true; mediaBytes: Uint8Array }
  | { ok: false; code: "unavailable" | "budget_exceeded" | "retryable"; message: string };

export interface RenderPort {
  readonly previewYouTubeMoment?: (input: YouTubePreviewInput) => Promise<YouTubePreviewResult>;
  readonly previewStoredMoment?: (input: StoredMomentPreviewInput) => Promise<YouTubePreviewResult>;
  readonly supports4k?: boolean;
  readonly authorizeYouTubeSource?: YouTubeSegmentRenderPort["authorize"];
  renderClip(input: RenderClipInput): Promise<RenderClipOutput>;
}

export interface ClipMediaStoragePort {
  putRenderedMedia(clipId: string, bytes: Uint8Array, queryable?: unknown): Promise<void>;
  getRenderedMedia(clipId: string): Promise<Uint8Array | null>;
  deleteRenderedMedia(clipId: string, queryable?: unknown): Promise<void>;
}

export interface VerificationEmailInput {
  to: string;
  token: string;
  verifyUrl: string;
  pendingSourceUrl: string | null;
}

export interface JobCompleteEmailInput {
  to: string;
  projectId: string;
  projectTitle: string;
  projectUrl: string;
  clipCount: number;
}

export interface TeamInviteEmailInput {
  to: string;
  token: string;
  inviteUrl: string;
  memberName: string;
  invitedByEmail: string;
  expiresAt: string;
}

export interface SocialConnectionAlertEmailInput {
  to: string;
  workspaceId: string;
  workspaceName: string;
  platform: SocialPlatform;
  action: "connected" | "disconnected";
  actorEmail: string;
  actorSeatId: string | null;
}

export interface PasswordResetEmailInput {
  to: string;
  token: string;
  resetUrl: string;
}

export type SentEmail =
  | {
      id: string;
      kind: "verification";
      to: string;
      subject: string;
      text: string;
      token: string;
      verifyUrl: string;
      pendingSourceUrl: string | null;
      sentAt: string;
    }
  | {
      id: string;
      kind: "job_complete";
      to: string;
      subject: string;
      text: string;
      projectId: string;
      projectUrl: string;
      sentAt: string;
    }
  | {
      id: string;
      kind: "team_invite";
      to: string;
      subject: string;
      text: string;
      token: string;
      inviteUrl: string;
      memberName: string;
      invitedByEmail: string;
      expiresAt: string;
      sentAt: string;
    }
  | {
      id: string;
      kind: "social_connection_alert";
      to: string;
      subject: string;
      text: string;
      workspaceId: string;
      workspaceName: string;
      platform: SocialPlatform;
      action: "connected" | "disconnected";
      actorEmail: string;
      actorSeatId: string | null;
      sentAt: string;
    }
  | {
      id: string;
      kind: "password_reset";
      to: string;
      subject: string;
      text: string;
      token: string;
      resetUrl: string;
      sentAt: string;
    };

export interface EmailPort {
  readonly outbox: readonly SentEmail[];
  sendVerificationEmail(input: VerificationEmailInput): Promise<void>;
  sendJobCompleteEmail(input: JobCompleteEmailInput): Promise<void>;
  sendTeamInviteEmail(input: TeamInviteEmailInput): Promise<void>;
  sendSocialConnectionAlertEmail(input: SocialConnectionAlertEmailInput): Promise<void>;
  sendPasswordResetEmail?(input: PasswordResetEmailInput): Promise<void>;
}

export interface SocialConnectionInfo {
  platform: SocialPlatform;
  accountLabel: string;
  handle: string;
  oauthTokenRef: string;
}

export interface PublishedPostRecord {
  id: string;
  workspaceId: string;
  clipId: string;
  platform: SocialPlatform;
  destinationLabel: string;
  title: string;
  description: string;
  hashtags: string[];
  scheduledFor: string | null;
  publishedAt: string;
  externalPostId: string;
}

export interface SocialPublishPort {
  readonly publishedPosts: readonly PublishedPostRecord[];
  connectAccount(input: {
    workspaceId: string;
    platform: SocialPlatform;
    accountLabel?: string;
    handle?: string;
  }): Promise<SocialConnectionInfo>;
  suggestCopy(input: {
    clipTitle: string;
    transcriptExcerpt: string;
    platform: SocialPlatform;
  }): Promise<{ title: string; description: string; hashtags: string[] }>;
  publishPost(input: {
    workspaceId: string;
    clipId: string;
    platform: SocialPlatform;
    destinationLabel: string;
    title: string;
    description: string;
    hashtags: string[];
    scheduledFor: string | null;
  }): Promise<{ externalPostId: string; publishedAt: string }>;
  getOptimalPostingTimes(input: {
    workspaceId: string;
    platform: SocialPlatform;
  }): Promise<string[]>;
}

export interface BillingPort {
  checkoutPlan(input: {
    userId: string;
    plan: Exclude<PlanTier, "free_trial">;
    interval: BillingInterval;
  }): Promise<{ ok: true; subscriptionRef: string }>;
  purchaseTopup(input: {
    userId: string;
    packCode: string;
    priceCents: number;
  }): Promise<{ ok: true; paymentRef: string }>;
  addExtraSeats(input: {
    userId: string;
    seats: number;
  }): Promise<{ ok: true; paymentRef: string }>;
}

export interface VerifiedJwtClaims {
  authUserId: string;
  email: string | null;
  emailVerified: boolean;
}

export interface JwtVerifier {
  verify(token: string): Promise<VerifiedJwtClaims>;
}

export interface AuthAdminUser {
  id: string;
  email: string;
  emailConfirmedAt: string | null;
  invitedAt: string | null;
  createdAt: string;
}

export interface InviteAuthUserInput {
  email: string;
  redirectTo?: string;
  data?: Record<string, unknown>;
}

export interface AuthAdminPort {
  getUserById(authUserId: string): Promise<AuthAdminUser | null>;
  findUserByEmail(email: string): Promise<AuthAdminUser | null>;
  inviteUserByEmail(input: InviteAuthUserInput): Promise<AuthAdminUser>;
  deleteUser(authUserId: string): Promise<void>;
}
