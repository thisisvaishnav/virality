import { Hono } from "hono";
import { z } from "zod";
import { framingTemplateSchema } from "../../shared/framing.js";
import { framingPreviewWindow } from "../../shared/framing-preview.js";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  QUALITY_MODES
} from "../../shared/types.js";
import type { AnalysisService } from "../services/analysis.js";
import { AppError } from "../services/errors.js";
import type { QueueService } from "../services/queue.js";
import type { RenderService } from "../services/render.js";
import type { SourceService } from "../services/source.js";
import type { WorkspaceService } from "../services/workspace.js";
import { extractRequestFingerprint } from "../services/trial.js";
import {
  createAuthMiddleware,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const renderProjectBodySchema = z
  .object({
    momentIds: z.array(z.string().min(1)).optional(),
    topN: z.number().int().min(1).max(20).optional(),
    resolution: z.literal("2160p").optional()
  })
  .optional();

const analyzeBodySchema = z
  .object({
    clipType: z.enum(CLIP_TYPES).optional(),
    qualityMode: z.enum(QUALITY_MODES).optional(),
    timeframeStartSec: z.number().min(0).optional(),
    timeframeEndSec: z.number().min(1).optional(),
    framingTemplate: framingTemplateSchema.optional(),
    captionEnabled: z.boolean().optional(),
    captionStyle: z.string().min(1).optional(),
    bannerEnabled: z.boolean().optional(),
    requestedClipCount: z.number().int().min(1).max(20).nullable().optional(),
    async: z.boolean().optional(),
    requestId: z.uuid().optional(),
    mode: z.enum(["sync", "async"]).optional()
  })
  .optional();

const updateMomentBodySchema = z.object({
  startSec: z.number().min(0).optional(),
  endSec: z.number().min(0).optional(),
  applySuggestedFix: z.boolean().optional(),
  selected: z.boolean().optional()
});

const framingPreviewBodySchema = z.object({ startSec: z.number().int().nonnegative() });

const bulkMomentsBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["select", "reject"]),
    momentIds: z.array(z.string().min(1)).min(1)
  }),
  z.object({
    action: z.enum(["select_top_n", "generate_top_n"]),
    topN: z.number().int().min(1).max(20)
  })
]);

const updateConfigBodySchema = z.object({
  clipType: z.enum(CLIP_TYPES),
  durationMode: z.enum(DURATION_MODES),
  durationMinSec: z.number().int().optional(),
  durationMaxSec: z.number().int().optional(),
  aspectRatio: z.enum(ASPECT_RATIOS),
  language: z.string().min(1),
  qualityMode: z.enum(QUALITY_MODES).optional(),
  timeframeStartSec: z.number().min(0),
  timeframeEndSec: z.number().min(1),
  autoHook: z.boolean(),
  smartReframing: z.boolean(),
  aiMusic: z.boolean(),
  captionStyle: z.string().min(1),
  fontFamily: z.string().optional(),
  primaryColor: z.string().optional(),
  accentColor: z.string().optional(),
  splitScreenEnabled: z.boolean(),
  splitScreenPreset: z.string().nullable(),
  splitRatio: z.string().min(1),
  framingTemplate: framingTemplateSchema.optional(),
  captionEnabled: z.boolean().optional(),
  bannerEnabled: z.boolean().optional(),
  requestedClipCount: z.number().int().min(1).max(20).nullable().optional(),
  resumePending: z.boolean().optional()
});

function parseOptionalInt(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return Math.floor(parsed);
}

export function createProjectRoutes(
  authDeps: AuthMiddlewareDeps,
  sourceService: SourceService,
  analysisService: AnalysisService,
  renderService: RenderService,
  queueService?: QueueService,
  workspaceService?: WorkspaceService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authDeps);

  router.use("*", requireAuth);

  router.get("/", async (c) => {
    const auth = c.get("auth");
    const workspaceId = c.req.query("workspaceId");
    const projects = await sourceService.listProjectsForUser(auth.user.id, workspaceId);
    return c.json({ projects }, 200);
  });

  router.get("/configure-context", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.query("projectId") || undefined;
    const timeframeStartSec = parseOptionalInt(c.req.query("timeframeStartSec"));
    const timeframeEndSec = parseOptionalInt(c.req.query("timeframeEndSec"));
    const language = c.req.query("language") || undefined;
    const trackView = c.req.query("track") === "1";

    const context = await sourceService.getConfigureContext({
      userId: auth.user.id,
      activeWorkspaceId: auth.activeWorkspace.id,
      projectId,
      timeframeStartSec,
      timeframeEndSec,
      language,
      trackView
    });

    return c.json(context, 200);
  });

  router.get("/:id", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const details = await sourceService.getProjectDetails(projectId, auth.user.id);
    return c.json(details, 200);
  });

  router.post("/:id/framing-preview", async (c) => {
    const auth = c.get("auth");
    const parsed = framingPreviewBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid preview start time.");
    const { project, source } = await sourceService.getProjectAndSource(c.req.param("id"), auth.user.id);
    if (project.workspaceId !== auth.activeWorkspace.id) throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found in the active workspace.");
    const window = framingPreviewWindow(source.durationSec, parsed.data.startSec);
    if (!window) throw new AppError(400, "VALIDATION_ERROR", "Choose a preview start inside the source video.");
    const bytes = await renderService.previewSourceWindow({ project, source, userId: auth.user.id,
      language: "auto", ...window, signal: c.req.raw.signal });
    return c.body(Uint8Array.from(bytes), 200, { "Content-Type": "video/mp4", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  });

  router.delete("/:id", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const result = await sourceService.deleteProject(projectId, auth.user.id);
    return c.json(result, 200);
  });

  router.put("/:id/config", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = updateConfigBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid project configuration payload.",
        parsed.error.flatten()
      );
    }

    const updated = await sourceService.updateProjectConfig({
      projectId,
      userId: auth.user.id,
      patch: parsed.data
    });

    return c.json(updated, 200);
  });

  router.post("/:id/analyze", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = analyzeBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid moment analysis payload.",
        parsed.error.flatten()
      );
    }

    const fingerprint = extractRequestFingerprint((name) => c.req.header(name));
    const isAsync = parsed.data?.async === true || parsed.data?.mode === "async";
    const body = parsed.data;
    const overrides =
      body &&
      (body.clipType ||
        body.qualityMode ||
        body.timeframeStartSec !== undefined ||
        body.timeframeEndSec !== undefined ||
        body.framingTemplate !== undefined ||
        body.captionEnabled !== undefined ||
        body.captionStyle !== undefined ||
        body.bannerEnabled !== undefined ||
        body.requestedClipCount !== undefined)
        ? {
            clipType: body.clipType,
            qualityMode: body.qualityMode,
            timeframeStartSec: body.timeframeStartSec,
            timeframeEndSec: body.timeframeEndSec,
            framingTemplate: body.framingTemplate,
            captionEnabled: body.captionEnabled,
            captionStyle: body.captionStyle,
            bannerEnabled: body.bannerEnabled,
            requestedClipCount: body.requestedClipCount
          }
        : undefined;

    if (isAsync && queueService) {
      const queued = await queueService.enqueueJob({
        projectId,
        userId: auth.user.id,
        overrides,
        fingerprint,
        requestId: parsed.data?.requestId
      });
      return c.json(queued, 202);
    }

    if (queueService && analysisService.hasStagedYouTubeAudio) {
      const { source } = await sourceService.getProjectAndSource(projectId, auth.user.id);
      if (analysisService.usesStagedYouTubeAudio(source.kind)) {
        // Synchronous callers share the same durable job and ledger as the dashboard.
        const accepted = await queueService.enqueueJob({ projectId, userId: auth.user.id, overrides, fingerprint });
        const job = await queueService.waitForStagedAnalysis(accepted.job, c.req.raw.signal);
        if (job.status === "failed") {
          const failure = job.failureReason ?? "Processing failed unexpectedly.";
          throw new AppError(500, "ANALYSIS_FAILED", failure, {
            jobId: job.id, refundedMinutes: job.billedMinutes,
            ...(failure.includes("Upload the original file") ? { fallbackAction: "manual_upload" } : {})
          });
        }
        return c.json(await analysisService.getProjectMoments(projectId, auth.user.id, job.id), 201);
      }
    }

    const result = await analysisService.analyzeProject({
      projectId,
      userId: auth.user.id,
      overrides,
      fingerprint
    });

    const ws = workspaceService
      ? await workspaceService.findByIdForUser(result.project.workspaceId, auth.user.id)
      : null;
    if (
      ws?.autoGenerateEnabled &&
      !analysisService.usesStagedYouTubeTranscript(result.source.kind) &&
      !result.project.isTrial &&
      result.moments.length > 0
    ) {
      await renderService.startRenderBatch({
        projectId,
        userId: auth.user.id,
        topN: Math.min(3, result.moments.length)
      });
    }

    return c.json(result, 201);
  });

  router.get("/:id/moments", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const result = await analysisService.getProjectMoments(projectId, auth.user.id);
    return c.json({ ...result, ...(renderService.canPreviewMoment(result.source) ? { momentPreviewAvailable: true } : {}),
      ...(renderService.canPreviewYouTubeMoment(result.source)
      ? { youtubeMomentPreviewAvailable: true } : {}) }, 200);
  });

  router.post("/:id/moments/:momentId/preview", async (c) => {
    const { user } = c.get("auth");
    const review = await analysisService.getProjectMoments(c.req.param("id"), user.id);
    const bytes = await renderService.previewMoment(review, c.req.param("momentId"), user.id, c.req.raw.signal);
    return c.body(Uint8Array.from(bytes), 200, {
      "Content-Type": "video/mp4",
      "Cache-Control": "private, no-store"
    });
  });

  router.patch("/:id/moments/:momentId", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const momentId = c.req.param("momentId");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = updateMomentBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid moment update payload.",
        parsed.error.flatten()
      );
    }

    const updated = await analysisService.updateMoment({
      projectId,
      momentId,
      userId: auth.user.id,
      ...parsed.data
    });
    return c.json(updated, 200);
  });

  router.post("/:id/moments/bulk", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = bulkMomentsBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid bulk moment action payload.",
        parsed.error.flatten()
      );
    }

    const result = await analysisService.bulkUpdateMoments({
      projectId,
      userId: auth.user.id,
      ...parsed.data
    });
    return c.json(result, 200);
  });

  router.post("/:id/render", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = renderProjectBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid render request payload.",
        parsed.error.flatten()
      );
    }

    const result = await renderService.startRenderBatch({
      projectId,
      userId: auth.user.id,
      momentIds: parsed.data?.momentIds,
      topN: parsed.data?.topN,
      resolution: parsed.data?.resolution
    });
    return c.json(result, 202);
  });

  router.get("/:id/clips", async (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const result = await renderService.listProjectClips(projectId, auth.user.id);
    return c.json(result, 200);
  });

  return router;
}
