import type {
  AnalysisJobDto,
  AspectRatio,
  AuthSessionDto,
  BillingInterval,
  BillingSummaryDto,
  CandidateMomentDto,
  ClipAppearanceDto,
  ClipDto,
  ClipType,
  ConfigureContextDto,
  EnqueueAnalysisResultDto,
  JobStatusResponseDto,
  PendingSourceMeta,
  PostingSchedulePreferencesDto,
  ProjectClipsResultDto,
  ProjectConfigDto,
  ProjectDto,
  ProjectMomentsResultDto,
  PublicConfigDto,
  QualityMode,
  SignupResultDto,
  SocialConnectionDto,
  SocialPlatform,
  SourceDto,
  SourceIngestResultDto,
  TeamSeatDto,
  TopupPackDto,
  TranscriptCueDto,
  UserDto,
  VerifyEmailResultDto,
  WorkspaceDto,
  WorkspaceListResponseDto,
  WorkspaceOverviewItemDto,
  WorkspacePresetConfigDto,
  WorkspacePresetDto,
  WorkspaceSeatSummaryDto,
  YouTubeInspectResultDto,
  YouTubeMetadataPreviewDto
} from "../../shared/types.js";

const DEVICE_ID_STORAGE_KEY = "virality_device_id";

function getClientDeviceId(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    let existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (!existing) {
      existing =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `dev_${Math.random().toString(36).slice(2)}_${Date.now()}`;
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    return null;
  }
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const isFormData =
    typeof FormData !== "undefined" && init?.body instanceof FormData;
  const deviceId = getClientDeviceId();
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(deviceId ? { "x-device-id": deviceId } : {}),
      ...(init?.body && !isFormData ? { "content-type": "application/json" } : {}),
      ...init?.headers
    }
  });

  if (!res.ok) {
    let code = "HTTP_ERROR";
    let message = `Request failed (${res.status})`;
    let details: unknown;
    try {
      const payload = (await res.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (payload.error?.code) {
        code = payload.error.code;
      }
      if (payload.error?.message) {
        message = payload.error.message;
      }
      if (payload.error?.details !== undefined) {
        details = payload.error.details;
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiClientError(res.status, code, message, details);
  }

  return (await res.json()) as T;
}

export const api = {
  getPublicConfig(): Promise<PublicConfigDto> {
    return requestJson<PublicConfigDto>("/api/public/config");
  },

  inspectYoutubeMetadata(url: string): Promise<YouTubeMetadataPreviewDto> {
    return requestJson<YouTubeMetadataPreviewDto>("/api/public/youtube-metadata", {
      method: "POST",
      body: JSON.stringify({ url })
    });
  },

  signup(input: {
    email: string;
    password: string;
    pendingSourceUrl?: string;
    pendingSourceMeta?: PendingSourceMeta;
  }): Promise<SignupResultDto> {
    return requestJson<SignupResultDto>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  verifyEmail(token: string): Promise<VerifyEmailResultDto> {
    return requestJson<VerifyEmailResultDto>("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token })
    });
  },

  login(input: { email: string; password: string }): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  logout(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/auth/logout", {
      method: "POST"
    });
  },

  getMe(): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/me");
  },

  switchWorkspace(workspaceId: string): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/active-workspace", {
      method: "POST",
      body: JSON.stringify({ workspaceId })
    });
  },

  clearPendingSource(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/auth/pending-source", {
      method: "DELETE"
    });
  },

  listWorkspaces(): Promise<WorkspaceListResponseDto> {
    return requestJson<WorkspaceListResponseDto>("/api/workspaces");
  },

  createWorkspace(input: {
    name: string;
    creatorName?: string;
    captionStyle?: string;
    fontFamily?: string;
    primaryColor?: string;
    accentColor?: string;
    logoUrl?: string | null;
    watermarkEnabled?: boolean;
    defaultClipType?: WorkspaceDto["defaultClipType"];
    aspectRatio?: WorkspaceDto["aspectRatio"];
    durationMode?: WorkspaceDto["durationMode"];
    durationMinSec?: number;
    durationMaxSec?: number;
    language?: string;
    qualityMode?: WorkspaceDto["qualityMode"];
    autoHook?: boolean;
    smartReframing?: boolean;
    aiMusic?: boolean;
    splitScreenEnabled?: boolean;
    splitScreenPreset?: string | null;
    splitRatio?: string;
    postingSchedule?: PostingSchedulePreferencesDto | null;
    activate?: boolean;
  }): Promise<{ workspace: WorkspaceDto; overview: WorkspaceOverviewItemDto }> {
    return requestJson("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  updateWorkspace(
    workspaceId: string,
    patch: Partial<{
      name: string;
      creatorName: string;
      captionStyle: string;
      fontFamily: string;
      primaryColor: string;
      accentColor: string;
      logoUrl: string | null;
      watermarkEnabled: boolean;
      defaultClipType: WorkspaceDto["defaultClipType"];
      aspectRatio: WorkspaceDto["aspectRatio"];
      durationMode: WorkspaceDto["durationMode"];
      durationMinSec: number;
      durationMaxSec: number;
      language: string;
      qualityMode: WorkspaceDto["qualityMode"];
      autoHook: boolean;
      smartReframing: boolean;
      aiMusic: boolean;
      splitScreenEnabled: boolean;
      splitScreenPreset: string | null;
      splitRatio: string;
      postingSchedule: PostingSchedulePreferencesDto | null;
    }>
  ): Promise<{ workspace: WorkspaceDto }> {
    return requestJson(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
  },

  deleteWorkspace(
    workspaceId: string
  ): Promise<{ ok: true; activeWorkspaceId: string }> {
    return requestJson(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "DELETE"
    });
  },

  duplicateWorkspace(
    workspaceId: string,
    overrides?: { name?: string; creatorName?: string }
  ): Promise<WorkspaceOverviewItemDto> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/duplicate`,
      {
        method: "POST",
        body: JSON.stringify(overrides ?? {})
      }
    );
  },

  createWorkspacePreset(
    workspaceId: string,
    input: { name: string; config?: Partial<WorkspacePresetConfigDto> }
  ): Promise<{ preset: WorkspacePresetDto }> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/presets`,
      {
        method: "POST",
        body: JSON.stringify(input)
      }
    );
  },

  applyWorkspacePreset(
    workspaceId: string,
    presetId: string
  ): Promise<{ workspace: WorkspaceDto; preset: WorkspacePresetDto }> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/presets/${encodeURIComponent(presetId)}/apply`,
      {
        method: "POST"
      }
    );
  },

  deleteWorkspacePreset(
    workspaceId: string,
    presetId: string
  ): Promise<{ ok: true }> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/presets/${encodeURIComponent(presetId)}`,
      {
        method: "DELETE"
      }
    );
  },

  connectSocialDestination(
    workspaceId: string,
    input: { platform: SocialPlatform; accountLabel?: string; handle?: string }
  ): Promise<{ connection: SocialConnectionDto }> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/connections`,
      {
        method: "POST",
        body: JSON.stringify(input)
      }
    );
  },

  disconnectSocialDestination(
    workspaceId: string,
    platform: SocialPlatform
  ): Promise<{ ok: true }> {
    return requestJson(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(platform)}`,
      {
        method: "DELETE"
      }
    );
  },

  addTeamSeat(input: {
    email: string;
    name?: string;
  }): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
    return requestJson("/api/workspaces/seats", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  removeTeamSeat(
    seatId: string
  ): Promise<{ ok: true; summary: WorkspaceSeatSummaryDto }> {
    return requestJson(`/api/workspaces/seats/${encodeURIComponent(seatId)}`, {
      method: "DELETE"
    });
  },

  trackEvent(input: {
    eventName: "upgrade_clicked";
    projectId?: string;
    properties?: Record<string, unknown>;
  }): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/analytics/events", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify(input)
    });
  },

  inspectYouTube(url: string): Promise<YouTubeInspectResultDto> {
    return requestJson<YouTubeInspectResultDto>("/api/sources/youtube/inspect", {
      method: "POST",
      body: JSON.stringify({ url })
    });
  },

  ingestYouTube(input: {
    url: string;
    workspaceId?: string;
    resumePending?: boolean;
  }): Promise<SourceIngestResultDto> {
    return requestJson<SourceIngestResultDto>("/api/sources/youtube", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  uploadSource(input: {
    file: File;
    durationHintSec?: number;
    workspaceId?: string;
    resumePending?: boolean;
  }): Promise<SourceIngestResultDto> {
    const formData = new FormData();
    formData.append("file", input.file);
    if (input.durationHintSec !== undefined) {
      formData.append("durationHintSec", String(input.durationHintSec));
    }
    if (input.workspaceId) {
      formData.append("workspaceId", input.workspaceId);
    }
    if (input.resumePending) {
      formData.append("resumePending", "true");
    }
    return requestJson<SourceIngestResultDto>("/api/sources/upload", {
      method: "POST",
      body: formData
    });
  },

  getConfigureContext(params?: {
    projectId?: string;
    timeframeStartSec?: number;
    timeframeEndSec?: number;
    language?: string;
    track?: boolean;
  }): Promise<ConfigureContextDto> {
    const query = new URLSearchParams();
    if (params?.projectId) query.set("projectId", params.projectId);
    if (params?.timeframeStartSec !== undefined) {
      query.set("timeframeStartSec", String(params.timeframeStartSec));
    }
    if (params?.timeframeEndSec !== undefined) {
      query.set("timeframeEndSec", String(params.timeframeEndSec));
    }
    if (params?.language) query.set("language", params.language);
    if (params?.track) query.set("track", "1");
    const qs = query.toString();
    return requestJson<ConfigureContextDto>(
      `/api/projects/configure-context${qs ? `?${qs}` : ""}`
    );
  },

  getProject(projectId: string): Promise<{
    project: SourceIngestResultDto["project"];
    source: SourceDto;
    config: ProjectConfigDto;
    costPreview: SourceIngestResultDto["costPreview"];
    balance: SourceIngestResultDto["balance"];
  }> {
    return requestJson(`/api/projects/${encodeURIComponent(projectId)}`);
  },

  updateProjectConfig(
    projectId: string,
    config: Omit<ProjectConfigDto, "resolvedDurationMinSec" | "resolvedDurationMaxSec"> & {
      resumePending?: boolean;
    }
  ): Promise<SourceIngestResultDto> {
    return requestJson<SourceIngestResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/config`,
      {
        method: "PUT",
        body: JSON.stringify(config)
      }
    );
  },

  listProjects(workspaceId?: string): Promise<{ projects: ProjectDto[] }> {
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    return requestJson<{ projects: ProjectDto[] }>(`/api/projects${qs}`);
  },

  analyzeProject(
    projectId: string,
    overrides?: {
      clipType?: ClipType;
      qualityMode?: QualityMode;
      timeframeStartSec?: number;
      timeframeEndSec?: number;
    }
  ): Promise<ProjectMomentsResultDto> {
    return requestJson<ProjectMomentsResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/analyze`,
      {
        method: "POST",
        body: JSON.stringify(overrides ?? {})
      }
    );
  },

  enqueueAnalysis(
    projectId: string,
    overrides?: {
      clipType?: ClipType;
      qualityMode?: QualityMode;
      timeframeStartSec?: number;
      timeframeEndSec?: number;
    }
  ): Promise<EnqueueAnalysisResultDto> {
    return requestJson<EnqueueAnalysisResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/analyze`,
      {
        method: "POST",
        body: JSON.stringify({ ...(overrides ?? {}), async: true })
      }
    );
  },

  getJobStatus(jobId: string): Promise<JobStatusResponseDto> {
    return requestJson<JobStatusResponseDto>(`/api/jobs/${encodeURIComponent(jobId)}`);
  },

  listJobs(workspaceId?: string): Promise<{ jobs: AnalysisJobDto[] }> {
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    return requestJson<{ jobs: AnalysisJobDto[] }>(`/api/jobs${qs}`);
  },

  hideWaitingGame(): Promise<{ user: UserDto; hideWaitingGame: boolean }> {
    return requestJson<{ user: UserDto; hideWaitingGame: boolean }>(
      "/api/jobs/waiting-game/hide",
      {
        method: "POST",
        body: JSON.stringify({ hide: true })
      }
    );
  },

  getProjectMoments(projectId: string): Promise<ProjectMomentsResultDto> {
    return requestJson<ProjectMomentsResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/moments`
    );
  },

  updateMoment(
    projectId: string,
    momentId: string,
    patch: {
      startSec?: number;
      endSec?: number;
      applySuggestedFix?: boolean;
      selected?: boolean;
    }
  ): Promise<{ moment: CandidateMomentDto }> {
    return requestJson<{ moment: CandidateMomentDto }>(
      `/api/projects/${encodeURIComponent(projectId)}/moments/${encodeURIComponent(momentId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch)
      }
    );
  },

  bulkUpdateMoments(
    projectId: string,
    payload:
      | { action: "select" | "reject"; momentIds: string[] }
      | { action: "select_top_n" | "generate_top_n"; topN: number }
  ): Promise<{
    action: string;
    updatedCount: number;
    selectedCount: number;
    moments: CandidateMomentDto[];
    weakerMoments: CandidateMomentDto[];
  }> {
    return requestJson(
      `/api/projects/${encodeURIComponent(projectId)}/moments/bulk`,
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    );
  },

  renderProjectClips(
    projectId: string,
    payload?: { momentIds?: string[]; topN?: number }
  ): Promise<ProjectClipsResultDto> {
    return requestJson<ProjectClipsResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/render`,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {})
      }
    );
  },

  getProjectClips(projectId: string): Promise<ProjectClipsResultDto> {
    return requestJson<ProjectClipsResultDto>(
      `/api/projects/${encodeURIComponent(projectId)}/clips`
    );
  },

  updateClip(
    clipId: string,
    patch: {
      title?: string;
      startSec?: number;
      endSec?: number;
      cropOffsetX?: number;
      captionCues?: TranscriptCueDto[];
      appearance?: Partial<ClipAppearanceDto>;
    }
  ): Promise<{ clip: ClipDto }> {
    return requestJson<{ clip: ClipDto }>(`/api/clips/${encodeURIComponent(clipId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
  },

  retryClip(clipId: string): Promise<{ clip: ClipDto }> {
    return requestJson<{ clip: ClipDto }>(
      `/api/clips/${encodeURIComponent(clipId)}/retry`,
      { method: "POST" }
    );
  },

  getBillingSummary(): Promise<BillingSummaryDto> {
    return requestJson<BillingSummaryDto>("/api/billing/summary");
  },

  trackUpgradeIntent(input?: {
    targetPlan?: "pro" | "agency";
    source?: string;
  }): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/billing/upgrade-intent", {
      method: "POST",
      body: JSON.stringify(input ?? {})
    });
  },

  checkoutPlan(input: {
    plan: "pro" | "agency";
    interval: BillingInterval;
  }): Promise<{
    subscriptionRef: string;
    monthlyEquivalentCents: number;
    annualTotalCents: number | null;
    summary: BillingSummaryDto;
  }> {
    return requestJson("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  purchaseTopup(packCode: string): Promise<{
    paymentRef: string;
    pack: TopupPackDto;
    summary: BillingSummaryDto;
  }> {
    return requestJson("/api/billing/topups", {
      method: "POST",
      body: JSON.stringify({ packCode })
    });
  },

  addExtraSeats(addSeats: number): Promise<{
    paymentRef: string;
    extraSeats: number;
    totalSeats: number;
    monthlySeatAddonCents: number;
    summary: BillingSummaryDto;
  }> {
    return requestJson("/api/billing/seats", {
      method: "POST",
      body: JSON.stringify({ addSeats })
    });
  }
};
