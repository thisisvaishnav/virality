export {
  CAMERA_REGION_IDS,
  FRAMING_LAYOUTS,
  FRAMING_TRACKING_MODES,
  FRAMING_WARNING_REASONS,
  MAX_BANNER_LINES,
  MAX_BANNER_TEXT_LENGTH,
  MIN_CAMERA_REGION_SIZE,
  type CameraRegion,
  type CameraRegionId,
  type FramingLayout,
  type FramingRenderSnapshot,
  type FramingTemplateV1,
  type FramingTrackingMode,
  type FramingWarning,
  type FramingWarningReason
} from "./framing.js";

import type {
  FramingTemplateV1,
  FramingWarning
} from "./framing.js";

export const PLAN_TIERS = ["free_trial", "pro", "agency"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const BILLING_INTERVALS = ["monthly", "annual"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const CLIP_TYPES = [
  "viral_clips",
  "memorable_phrases",
  "topic_clips",
  "jokes_funny_moments"
] as const;
export type ClipType = (typeof CLIP_TYPES)[number];

export const CLIP_TYPE_LABELS: Record<ClipType, string> = {
  viral_clips: "Viral Clips",
  memorable_phrases: "Memorable Phrases",
  topic_clips: "Topic Clips",
  jokes_funny_moments: "Jokes / Funny Moments"
};

export const QUALITY_MODE_LABELS: Record<QualityMode, string> = {
  stricter: "Stricter",
  balanced: "Balanced",
  more_volume: "More volume"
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
  "source_loaded",
  "framing_saved",
  "generation_started",
  "candidates_shown",
  "first_strong_moment_seen",
  "first_clip_rendered",
  "clip_exported",
  "trial_clip_downloaded",
  "upgrade_clicked",
  "upgrade_completed",
  "publish_clicked",
  "publish_completed",
  "workspace_created",
  "processing_failed"
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

export const ALL_ANALYTICS_EVENT_NAMES = [
  ...ANALYTICS_EVENT_NAMES,
  "social_connection_updated"
] as const;
export type TrackedAnalyticsEventName = (typeof ALL_ANALYTICS_EVENT_NAMES)[number];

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
  trialIneligible?: boolean;
  createdAt: string;
}

export interface PostingSchedulePreferencesDto {
  timezone: string;
  preferredDays: string[];
  preferredTimes: string[];
  cadenceNote: string;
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
  postingSchedule: PostingSchedulePreferencesDto | null;
  autoGenerateSuggestedAt: string | null;
  autoGenerateEnabled: boolean;
  unchangedRunsCount: number;
  createdAt: string;
}

export interface WorkspacePresetConfigDto {
  clipType: ClipType;
  durationMode: DurationMode;
  durationMinSec: number;
  durationMaxSec: number;
  aspectRatio: AspectRatio;
  language: string;
  qualityMode: QualityMode;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
  framingTemplate?: FramingTemplateV1;
  framingRevision?: number;
  captionEnabled?: boolean;
  bannerEnabled?: boolean;
  requestedClipCount?: number | null;
}

export interface WorkspacePresetDto {
  id: string;
  workspaceId: string;
  name: string;
  config: WorkspacePresetConfigDto;
  createdAt: string;
}

export interface SocialConnectionDto {
  id: string;
  workspaceId: string;
  platform: SocialPlatform;
  accountLabel: string;
  handle: string;
  connectedAt: string;
}

export const SEAT_STATUSES = ["invited", "active", "suspended"] as const;
export type SeatStatus = (typeof SEAT_STATUSES)[number];

export interface OwnerActor {
  type: "owner";
  userId: string;
  authUserId?: string;
  seatId: null;
  email: string;
  name: string;
  isOwner: true;
}

export interface MemberActor {
  type: "member";
  userId: string;
  authUserId?: string;
  seatId: string;
  email: string;
  name: string;
  isOwner: false;
}

export type SessionActorDto = OwnerActor | MemberActor;

/** Narrows a resolved SessionActorDto to a verified Account Owner actor. */
export function isOwnerActor(actor: SessionActorDto): actor is OwnerActor {
  return actor.type === "owner" && actor.isOwner === true && actor.seatId === null;
}

export interface TeamSeatDto {
  id: string;
  email: string;
  name: string;
  isOwner: boolean;
  addedAt: string;
  status: SeatStatus;
  acceptedAt?: string | null;
  suspendedAt?: string | null;
}

export interface InvitePreviewDto {
  email: string;
  name: string;
  expiresAt: string;
}

export interface DowngradePreviewDto {
  currentPlan: PlanTier;
  targetPlan: PlanTier;
  seatsToSuspendCount: number;
  extraSeatsToReset: number;
  message: string;
}

export interface WorkspaceSeatSummaryDto {
  plan: PlanTier;
  includedSeats: number;
  extraSeats: number;
  totalSeats: number;
  usedSeats: number;
  seats: TeamSeatDto[];
}

export interface WorkspaceLimitsDto {
  plan: PlanTier;
  maxWorkspaces: number;
  usedWorkspaces: number;
  canCreateMore: boolean;
  enforcesCap: boolean;
}

export interface WorkspaceOverviewItemDto {
  workspace: WorkspaceDto;
  presets: WorkspacePresetDto[];
  socialConnections: SocialConnectionDto[];
  counts: {
    sources: number;
    projects: number;
    clips: number;
    publishJobs: number;
  };
}

export interface WorkspaceListResponseDto {
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
  overviews: WorkspaceOverviewItemDto[];
  limits: WorkspaceLimitsDto;
  seats: WorkspaceSeatSummaryDto | null;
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

export type PaywallFeature =
  | "post"
  | "edit"
  | "ai_music"
  | "resolution_1080p"
  | "clean_export"
  | "expired"
  | "source_cap"
  | "trial_used";

export interface TrialCapabilitiesDto {
  canAnalyze: boolean;
  canRender: boolean;
  canDownload: boolean;
  canEditBasic: boolean;
  canEditAdvanced: boolean;
  canUseAiMusic: boolean;
  canExport1080p: boolean;
  canCleanExport: boolean;
  canDirectPublish: boolean;
  canCreateWorkspace: boolean;
}

export interface TrialStatusDto {
  isTrialUser: boolean;
  hasUsedAttempt: boolean;
  attemptUsedAt: string | null;
  trialExpiresAt: string | null;
  isExpired: boolean;
  trialIneligible?: boolean;
  remainingHours: number | null;
  maxSourceMinutes: number;
  maxClipsPerRun: number;
  retentionHours: number;
  capabilities: TrialCapabilitiesDto;
}

export interface AuthSessionDto {
  user: UserDto;
  actor: SessionActorDto;
  activeWorkspace: WorkspaceDto;
  workspaces: WorkspaceDto[];
  pendingSource: PendingSource | null;
  trial: TrialStatusDto;
  activeWorkspaceConnections?: SocialConnectionDto[];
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
  redirectTo: "/dashboard/configure" | "/dashboard";
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export const SOURCE_KINDS = ["youtube", "upload"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_STATUSES = ["ready", "error", "expired", "deleted"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const PROJECT_STATUSES = [
  "configuring",
  "queued",
  "processing",
  "needs_review",
  "approved",
  "expired",
  "deleted"
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const CAPTION_STYLES = [
  { id: "bold_lime", label: "Bold Lime Highlight", description: "Bold type with a lime accent" },
  { id: "clean_minimal", label: "Clean Minimal Sans", description: "Simple, understated type" },
  { id: "high_contrast", label: "High-Contrast Broadcast", description: "White type on a black plate" },
  { id: "boxed_word", label: "Boxed Word Pop", description: "Bold type with a boxed accent" },
  { id: "editorial_serif", label: "Editorial Serif", description: "Warm cream serif text" },
  { id: "cyan_outline", label: "Cyan Outline", description: "Bright cyan type with a dark outline" }
] as const;

export function hasFixedCaptionPalette(style: string): boolean {
  return style === "editorial_serif" || style === "cyan_outline";
}

export const SPLIT_SCREEN_PRESETS = [
  { id: "kinetic_abstract", label: "Kinetic Abstract Loop" },
  { id: "nature_calm", label: "Calm Nature Backdrop" },
  { id: "studio_gradient", label: "Studio Motion Gradient" },
  { id: "craft_process", label: "Overhead Craft Loop" },
  { id: "runner_loop", label: "Neon Runner" },
  { id: "asmr_motion", label: "ASMR-inspired Motion" }
] as const;

export const SPLIT_RATIOS = ["50:50", "60:40", "70:30"] as const;
export type SplitRatio = (typeof SPLIT_RATIOS)[number];

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "pt", label: "Portuguese" },
  { code: "ja", label: "Japanese" },
  { code: "hi", label: "Hindi" }
] as const;

export interface SourceDto {
  id: string;
  workspaceId: string;
  userId: string;
  kind: SourceKind;
  youtubeUrl: string | null;
  youtubeVideoId: string | null;
  title: string;
  thumbnailUrl: string | null;
  durationSec: number;
  filePath: string | null;
  status: SourceStatus;
  failureCode: string | null;
  failureReason: string | null;
  retentionExpiresAt: string | null;
  deletedAt: string | null;
  isExpired: boolean;
  remainingDays: number | null;
  remainingHours: number | null;
  createdAt: string;
}

export interface ProjectConfigDto {
  clipType: ClipType;
  durationMode: DurationMode;
  durationMinSec: number;
  durationMaxSec: number;
  resolvedDurationMinSec: number;
  resolvedDurationMaxSec: number;
  aspectRatio: AspectRatio;
  language: string;
  qualityMode: QualityMode;
  timeframeStartSec: number;
  timeframeEndSec: number;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
  framingTemplate?: FramingTemplateV1;
  framingRevision?: number;
  captionEnabled?: boolean;
  bannerEnabled?: boolean;
  requestedClipCount?: number | null;
}

export interface ProjectDto {
  id: string;
  workspaceId: string;
  userId: string;
  sourceId: string;
  title: string;
  isTrial: boolean;
  status: ProjectStatus;
  expiresAt: string | null;
  sourceRetentionExpiresAt: string | null;
  clipRetentionExpiresAt: string | null;
  isExpired: boolean;
  isSourceExpired: boolean;
  isClipExpired: boolean;
  sourceRemainingDays: number | null;
  clipRemainingDays: number | null;
  sourceRemainingHours: number | null;
  clipRemainingHours: number | null;
  createdAt: string;
}

export interface BalanceSummaryDto {
  plan: PlanTier;
  monthlyLimitMinutes: number;
  monthlyRemainingMinutes: number;
  topupRemainingMinutes: number;
  remainingMinutes: number;
  resetDate: string;
  isTrialAllowance: boolean;
}

export const LEDGER_ENTRY_TYPES = [
  "monthly_grant",
  "monthly_expire",
  "topup_grant",
  "topup_expire",
  "reserve",
  "settle",
  "refund"
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export const LEDGER_BUCKETS = ["monthly", "topup"] as const;
export type LedgerBucket = (typeof LEDGER_BUCKETS)[number];

export interface MinuteLedgerEntryDto {
  id: string;
  userId: string;
  jobId: string | null;
  entryType: LedgerEntryType;
  bucket: LedgerBucket;
  minutesDelta: number;
  expiresAt: string | null;
  note: string | null;
  createdAt: string;
}

export interface TopupPackDto {
  id: string;
  packCode: string;
  label: string;
  totalMinutes: number;
  remainingMinutes: number;
  priceCents: number;
  expiresAt: string;
  createdAt: string;
}

export type OutOfMinutesOptionKind = "trim_timeframe" | "top_up" | "upgrade";

export interface OutOfMinutesOptionsDto {
  requiredMinutes: number;
  remainingMinutes: number;
  shortfallMinutes: number;
  recommendedOption: OutOfMinutesOptionKind;
  trimTimeframe: {
    available: boolean;
    maxAffordableMinutes: number;
    suggestedStartSec: number;
    suggestedEndSec: number;
    estimatedCostCents: number;
    label: string;
    description: string;
  };
  topUp: {
    available: boolean;
    packCode: string;
    packLabel: string;
    minutes: number;
    priceCents: number;
    validMonths: number;
    description: string;
  };
  upgrade: {
    available: boolean;
    targetPlan: Exclude<PlanTier, "free_trial">;
    planName: string;
    monthlyPriceCents: number;
    annualMonthlyEquivalentCents: number;
    monthlyMinutes: number;
    additionalMinutes: number;
    description: string;
  };
}

export interface BillingSummaryDto {
  user: UserDto;
  balance: BalanceSummaryDto;
  includedSeats: number;
  extraSeats: number;
  totalSeats: number;
  extraSeatMonthlyCents: number | null;
  topupPacks: TopupPackDto[];
  ledger: MinuteLedgerEntryDto[];
}

export interface CostPreviewDto {
  timeframeStartSec: number;
  timeframeEndSec: number;
  selectedDurationSec: number;
  estimatedMinutes: number;
  reusedMinutes: number;
  billedMinutes: number;
  remainingAfterRunMinutes: number;
  exceedsBalance: boolean;
  exceedsTrialCap: boolean;
  outOfMinutes: OutOfMinutesOptionsDto | null;
}

export interface ConfigureContextDto {
  workspace: WorkspaceDto;
  balance: BalanceSummaryDto;
  project: ProjectDto | null;
  source: SourceDto | null;
  config: ProjectConfigDto;
  costPreview: CostPreviewDto;
  presets?: WorkspacePresetDto[];
}

export interface SourceIngestResultDto {
  source: SourceDto;
  project: ProjectDto;
  config: ProjectConfigDto;
  costPreview: CostPreviewDto;
  balance: BalanceSummaryDto;
}

export interface YouTubeInspectResultDto {
  ok: true;
  videoId: string;
  title: string;
  thumbnailUrl: string;
  durationSec: number;
  requiredMinutes: number;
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

export interface ProviderAvailabilityDto {
  billing: boolean;
  socialPublishing: boolean;
}

export interface PublicConfigDto {
  supabaseUrl: string;
  supabasePublishableKey: string;
  trustClaims: TrustClaimsDto;
  providerAvailability: ProviderAvailabilityDto;
  mediaGenerationAvailable: boolean;
  youtubeGenerationAvailable: boolean;
  authorizedYouTubeGenerationAvailable?: boolean;
  publisherSourceAvailable?: boolean;
  publisherCanaryAvailable?: boolean;
  maxUploadBytes?: number;
  originalUploadMaxBytes?: number;
  export4kAvailable?: boolean;
  framingStudioAvailable?: boolean;
  referenceFramesAvailable?: boolean;
  framingVideoPreviewAvailable?: boolean;
}

export const STRENGTH_LABELS = ["strong", "medium", "weak"] as const;
export type StrengthLabel = (typeof STRENGTH_LABELS)[number];

export const FIX_CONFIDENCES = ["high", "low", "none"] as const;
export type FixConfidence = (typeof FIX_CONFIDENCES)[number];

export interface TranscriptCueDto {
  startSec: number;
  endSec: number;
  text: string;
}

export const QUEUE_TIERS = ["agency", "pro", "free"] as const;
export type QueueTier = (typeof QUEUE_TIERS)[number];

export const ANALYSIS_JOB_STAGES = [
  "queued",
  "fetching",
  "preparing",
  "transcribing",
  "scoring",
  "rendering",
  "completed",
  "failed"
] as const;
export type AnalysisJobStage = (typeof ANALYSIS_JOB_STAGES)[number];

export interface AnalysisJobDto {
  id: string;
  projectId: string;
  workspaceId: string;
  userId: string;
  timeframeStartSec: number;
  timeframeEndSec: number;
  reusedMinutes: number;
  billedMinutes: number;
  status: string;
  friendlyStage: string;
  technicalDetail: string | null;
  progressPct: number;
  queueTier: QueueTier;
  queuePosition: number;
  etaSeconds: number;
  isCongested: boolean;
  failureReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface JobStatusResponseDto {
  job: AnalysisJobDto;
  project: ProjectDto;
  source: SourceDto;
  hideWaitingGame: boolean;
  congestionNotice: string | null;
}

export interface EnqueueAnalysisResultDto {
  job: AnalysisJobDto;
  project: ProjectDto;
  source: SourceDto;
  congestionNotice: string | null;
}

export interface CandidateSubScoresDto {
  hook: number;
  retention: number;
  emotion: number;
  clarity: number;
  trendRelevance: number;
}

export interface CandidateMomentDto {
  id: string;
  projectId: string;
  jobId: string;
  rankOrder: number;
  startSec: number;
  endSec: number;
  predictedLengthSec: number;
  suggestedStartSec: number | null;
  suggestedEndSec: number | null;
  autoFixed: boolean;
  fixConfidence: FixConfidence;
  fixNote: string | null;
  summary: string;
  oneLineReason: string;
  weakTraitWarning: string | null;
  overallScore: number;
  strengthLabel: StrengthLabel;
  subScores: CandidateSubScoresDto;
  isWeakerCandidate: boolean;
  selected: boolean;
  transcriptExcerpt: string;
}

export interface QualityFramingDto {
  maxClipsCeiling: number;
  requestedCount?: number | null;
  returnedCount?: number;
  headline: string;
  qualityMode: QualityMode;
  clipType: ClipType;
  zeroResultExplanation: string | null;
  fewerResultsExplanation?: string | null;
  scoringNote: "Prioritized using hook, retention, emotion, clarity, and trend signals";
}

export interface ProjectMomentsResultDto {
  momentPreviewAvailable?: boolean;
  youtubeMomentPreviewAvailable?: boolean;
  projectFramingRevision?: number;
  needsRerenderCount?: number;
  project: ProjectDto;
  source: SourceDto;
  config: ProjectConfigDto;
  job: AnalysisJobDto | null;
  moments: CandidateMomentDto[];
  weakerMoments: CandidateMomentDto[];
  qualityFraming: QualityFramingDto;
  transcriptCues: TranscriptCueDto[];
}

export const RENDER_STATUSES = ["queued", "rendering", "ready", "failed"] as const;
export type RenderStatus = (typeof RENDER_STATUSES)[number];

export const APPROVAL_STATUSES = [
  "ready",
  "needs_review",
  "approved",
  "scheduled",
  "published"
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const CLIP_RESOLUTIONS = ["720p", "1080p", "2160p"] as const;
export type ClipResolution = (typeof CLIP_RESOLUTIONS)[number];

export const EDITOR_FONT_FAMILIES = [
  "Geist",
  "Inter",
  "Space Grotesk",
  "Plus Jakarta Sans"
] as const;

export interface ClipAppearanceDto {
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
}

export interface ClipDto {
  id: string;
  projectId: string;
  workspaceId: string;
  momentId: string | null;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  captionCues: TranscriptCueDto[];
  cropOffsetX: number;
  appearance: ClipAppearanceDto;
  framingOverride?: FramingTemplateV1 | null;
  effectiveFraming?: FramingTemplateV1 | null;
  captionEnabled?: boolean;
  bannerEnabled?: boolean;
  bannerText?: string | null;
  framingWarnings?: FramingWarning[];
  framingRevision?: number;
  needsRerender?: boolean;
  resolution: ClipResolution;
  watermarked: boolean;
  renderStatus: RenderStatus;
  autoRetryCount: number;
  renderError: string | null;
  approvalStatus: ApprovalStatus;
  mediaUrl: string | null;
  vttUrl: string | null;
  retentionExpiresAt: string | null;
  isExpired: boolean;
  remainingDays: number | null;
  remainingHours: number | null;
  createdAt: string;
}

export interface RenderBatchSummaryDto {
  total: number;
  queued: number;
  rendering: number;
  ready: number;
  failed: number;
}

export interface ProjectClipsResultDto {
  projectId: string;
  clips: ClipDto[];
  summary: RenderBatchSummaryDto;
}

export const PUBLISH_JOB_STATUSES = [
  "draft",
  "scheduled",
  "published",
  "failed"
] as const;
export type PublishJobStatus = (typeof PUBLISH_JOB_STATUSES)[number];

export interface PublishJobDto {
  id: string;
  clipId: string | null;
  workspaceId: string;
  platform: SocialPlatform;
  destinationLabel: string;
  title: string;
  description: string;
  hashtags: string[];
  scheduledFor: string | null;
  recommendedTime: string | null;
  status: PublishJobStatus;
  externalPostId: string | null;
  publishedAt: string | null;
  errorMessage: string | null;
}

export interface BoardClipDto extends ClipDto {
  projectTitle: string;
  projectStatus: ProjectStatus;
  isExpired: boolean;
  transcriptExcerpt: string;
  publishJobs: PublishJobDto[];
}

export interface BoardSummaryDto {
  totalClips: number;
  ready: number;
  needsReview: number;
  approved: number;
  scheduled: number;
  published: number;
}

export interface BoardResponseDto {
  workspace: WorkspaceDto;
  socialConnections: SocialConnectionDto[];
  clips: BoardClipDto[];
  counts: BoardSummaryDto;
  activeJobs: AnalysisJobDto[];
  projectsNeedingApproval: ProjectDto[];
  recentProjects: ProjectDto[];
}

export interface PlatformCopySuggestionDto {
  platform: SocialPlatform;
  title: string;
  description: string;
  hashtags: string[];
}

export interface AdvisoryPostingTimesDto {
  youtube: string[];
  instagram: string[];
  advisoryNote: string;
  overridesWorkspaceSchedule: false;
}

export interface PublishPrepareResponseDto {
  clip: BoardClipDto;
  workspace: WorkspaceDto;
  socialConnections: SocialConnectionDto[];
  suggestions: {
    youtube: PlatformCopySuggestionDto;
    instagram: PlatformCopySuggestionDto;
  };
  advisoryPostingTimes: AdvisoryPostingTimesDto;
  supportedPlatforms: readonly SocialPlatform[];
  excludedPlatforms: readonly string[];
}

export interface PublishPlatformTargetInput {
  platform: SocialPlatform;
  title: string;
  description: string;
  hashtags: string[];
}

export interface PublishClipResponseDto {
  clip: BoardClipDto;
  publishJobs: PublishJobDto[];
  mode: "publish" | "schedule";
}

export interface AutoGenerateDecisionResponseDto {
  workspace: WorkspaceDto;
}

export interface AnalyticsEventDto {
  id: string;
  userId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  eventName: TrackedAnalyticsEventName;
  properties: Record<string, unknown>;
  createdAt: string;
}

export interface AnalyticsEventsSummaryDto {
  totalCount: number;
  countsByEvent: Record<TrackedAnalyticsEventName, number>;
  firstStrongMomentSeen: boolean;
  trialClipDownloaded: boolean;
}

export interface AnalyticsEventsResponseDto {
  events: AnalyticsEventDto[];
  summary: AnalyticsEventsSummaryDto;
}

export type BenchmarkComputeCondition = "nominal" | "constrained";
export type BenchmarkQueueCondition = "clear" | "congested";

export interface BenchmarkRecordDto {
  fixtureId: string;
  label: string;
  plan: PlanTier;
  sourceDurationSec: number;
  sourceType: SourceKind;
  computeConditions: BenchmarkComputeCondition;
  queueConditions: BenchmarkQueueCondition;
  timeToFirstMomentMs: number;
  timeToFirstClipMs: number;
  totalCompletionMs: number;
  strongClipCount: number;
  qualifyingMomentCount: number;
  renderedClipCount: number;
  firstStrongMomentSeen: boolean;
  isCongestedObserved: boolean;
}

export interface BenchmarkReportDto {
  generatedAt: string;
  fixtureCount: number;
  summary: {
    allPassed: boolean;
    maxStrongClipCount: number;
    avgTimeToFirstMomentMs: number;
    avgTimeToFirstClipMs: number;
    avgTotalCompletionMs: number;
  };
  records: BenchmarkRecordDto[];
}
