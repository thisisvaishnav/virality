export const PLAN_TIERS = ["free_trial", "pro", "agency"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const BILLING_INTERVALS = ["monthly", "annual"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const CLIP_TYPES = [
  "viral_clips",
  "memorable_phrases",
  "topic_clips",
  "speakers_insights",
  "jokes_funny_moments"
] as const;
export type ClipType = (typeof CLIP_TYPES)[number];

export const CLIP_TYPE_LABELS: Record<ClipType, string> = {
  viral_clips: "Viral Clips",
  memorable_phrases: "Memorable Phrases",
  topic_clips: "Topic Clips",
  speakers_insights: "Speaker's Insights",
  jokes_funny_moments: "Jokes / Funny Moments"
};

export const ASPECT_RATIOS = ["9:16", "16:9", "1:1"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const DURATION_MODES = ["auto", "custom"] as const;
export type DurationMode = (typeof DURATION_MODES)[number];

export const QUALITY_MODES = ["stricter", "balanced", "more_volume"] as const;
export type QualityMode = (typeof QUALITY_MODES)[number];

export const SOCIAL_PLATFORMS = ["youtube", "instagram"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const ANALYTICS_EVENT_NAMES = [
  "landing_video_pasted",
  "email_verified",
  "configure_viewed",
  "generation_started",
  "first_strong_moment_seen",
  "first_clip_rendered",
  "trial_clip_downloaded",
  "upgrade_clicked",
  "upgrade_completed",
  "publish_clicked",
  "publish_completed",
  "workspace_created",
  "processing_failed"
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

export interface UserDto {
  id: string;
  email: string;
  emailVerified: boolean;
  plan: PlanTier;
  billingInterval: BillingInterval | null;
  billingCycleStart: string | null;
  billingCycleEnd: string | null;
  extraSeats: number;
  hideWaitingGame: boolean;
  createdAt: string;
}

export interface WorkspaceDto {
  id: string;
  ownerUserId: string;
  name: string;
  creatorName: string;
  isDefault: boolean;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  watermarkEnabled: boolean;
  defaultClipType: ClipType;
  aspectRatio: AspectRatio;
  durationMode: DurationMode;
  durationMinSec: number;
  durationMaxSec: number;
  language: string;
  qualityMode: QualityMode;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
  autoGenerateSuggestedAt: string | null;
  autoGenerateEnabled: boolean;
  unchangedRunsCount: number;
  createdAt: string;
}

export interface PendingSourceMeta {
  videoId?: string;
  title?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  requiredMinutes?: number;
}

export interface PendingSource {
  url: string;
  meta: PendingSourceMeta | null;
}

export interface AuthSessionDto {
  user: UserDto;
  activeWorkspace: WorkspaceDto;
  workspaces: WorkspaceDto[];
  pendingSource: PendingSource | null;
}

export interface SignupResultDto {
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
  };
  verificationRequired: true;
  pendingSource: PendingSource | null;
}

export interface VerifyEmailResultDto extends AuthSessionDto {
  redirectTo: "/app/configure" | "/app";
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface YouTubeMetadataPreviewDto {
  url: string;
  videoId: string;
  title: string;
  thumbnailUrl: string;
  durationSec: number;
  requiredMinutes: number;
}

export interface TrustClaimsDto {
  noModelTraining: boolean;
  deleteAnytime: boolean;
  noCardRequired: boolean;
}

export interface PublicConfigDto {
  trustClaims: TrustClaimsDto;
}
