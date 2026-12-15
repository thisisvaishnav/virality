import type { PublisherCanaryScope } from "../adapters/hosted-publisher-canary.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { AppError } from "../services/errors.js";
import type { SourceService } from "../services/source.js";
import {
  createAuthMiddleware,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const youtubeIngestSchema = z.object({
  url: z.string().trim().min(1, "Enter a YouTube URL."),
  workspaceId: z.string().optional(),
  resumePending: z.boolean().optional()
});

const youtubeInspectSchema = z.object({
  url: z.string().trim().min(1, "Enter a YouTube URL.")
});

const jsonUploadSchema = z.object({
  fileName: z.string().trim().min(1),
  mimeType: z.string().trim().default("video/mp4"),
  sizeBytes: z.number().int(),
  durationHintSec: z.number().int().positive().optional(),
  workspaceId: z.string().optional(),
  resumePending: z.boolean().optional()
});

export function createSourceRoutes(
  authDeps: AuthMiddlewareDeps,
  sourceService: SourceService,
  publisherCanary?: PublisherCanaryScope
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authDeps);

  router.use("*", requireAuth);
  const maxUploadBytes = sourceService.maxUploadBytes;
  if (maxUploadBytes !== undefined) {
    router.use("/upload", bodyLimit({
      maxSize: maxUploadBytes + 64 * 1024,
      onError: () => { throw new AppError(413, "FILE_TOO_LARGE", "That video exceeds the upload size limit."); }
    }));
  }

  async function allowsPublisher(c: Context<{ Variables: AppVariables }>): Promise<boolean> {
    return publisherCanary?.allowsActor(c.get("auth").actor, c.get("authClaims").authUserId) ?? false;
  }
  async function requirePublisherIfScoped(c: Context<{ Variables: AppVariables }>): Promise<void> {
    if (publisherCanary && !(await allowsPublisher(c))) {
      throw new AppError(403, "PUBLISHER_SOURCE_UNAVAILABLE", "Publisher sources are not available for this account.");
    }
  }
  router.get("/publisher-capability", async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ publisherSourceAvailable: await allowsPublisher(c) });
  });

  router.post("/youtube/inspect", async (c) => {
    await requirePublisherIfScoped(c);
    const rawBody = await c.req.json().catch(() => null);
    const parsed = youtubeInspectSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Enter a YouTube URL.");
    }
    const result = await sourceService.inspectYouTubeOnly(parsed.data.url);
    return c.json(result, 200);
  });

  router.post("/youtube", async (c) => {
    await requirePublisherIfScoped(c);
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = youtubeIngestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Enter a valid YouTube URL.");
    }

    const result = await sourceService.ingestYouTube({
      userId: auth.user.id,
      workspaceId: parsed.data.workspaceId ?? auth.activeWorkspace.id,
      url: parsed.data.url
    });

    return c.json(result, 201);
  });

  router.post("/upload", async (c) => {
    const auth = c.get("auth");
    const contentType = c.req.header("content-type") ?? "";

    let file: Blob | undefined;
    let fileName: string;
    let mimeType: string;
    let sizeBytes: number;
    let durationHintSec: number | undefined;
    let workspaceId: string | undefined;
    let resumePending = false;
    let recoveryProjectId: string | undefined;

    if (contentType.includes("multipart/form-data")) {
      const body = await c.req.parseBody().catch(() => {
        throw new AppError(400, "INVALID_FILE", "The video upload could not be read.");
      });
      const fileField = body["file"];
      if (!fileField || typeof fileField === "string") {
        throw new AppError(400, "INVALID_FILE", "Select a video file to upload.");
      }
      file = fileField;
      fileName = fileField.name;
      mimeType = fileField.type || "application/octet-stream";
      sizeBytes = fileField.size;

      const durationRaw = body["durationHintSec"];
      if (typeof durationRaw === "string" && durationRaw.trim().length > 0) {
        const parsedDuration = Number(durationRaw);
        if (Number.isFinite(parsedDuration) && parsedDuration > 0) {
          durationHintSec = Math.floor(parsedDuration);
        }
      }
      if (typeof body["workspaceId"] === "string" && body["workspaceId"].trim()) {
        workspaceId = body["workspaceId"].trim();
      }
      resumePending =
        body["resumePending"] === "true" || body["resumePending"] === "1";
      if (typeof body["recoveryProjectId"] === "string") recoveryProjectId = body["recoveryProjectId"];
    } else {
      const rawBody = await c.req.json().catch(() => null);
      const parsed = jsonUploadSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid manual upload payload.",
          parsed.error.flatten()
        );
      }
      fileName = parsed.data.fileName;
      mimeType = parsed.data.mimeType;
      sizeBytes = parsed.data.sizeBytes;
      durationHintSec = parsed.data.durationHintSec;
      workspaceId = parsed.data.workspaceId;
      resumePending = parsed.data.resumePending ?? false;
    }

    if (recoveryProjectId) {
      if (!file) throw new AppError(422, "INVALID_FILE", "Choose the original video file.");
      const result = await sourceService.attachOriginalForRecovery({
        userId: auth.user.id, workspaceId: auth.activeWorkspace.id, projectId: recoveryProjectId,
        upload: { file, fileName, mimeType, sizeBytes }
      });
      return c.json(result, 201);
    }

    const result = await sourceService.ingestUpload({
      userId: auth.user.id,
      workspaceId: workspaceId ?? auth.activeWorkspace.id,
      upload: {
        fileName,
        mimeType,
        sizeBytes,
        ...(file ? { file } : {}),
        ...(durationHintSec !== undefined ? { durationHintSec } : {})
      }
    });

    return c.json(result, 201);
  });

  router.post("/upload-original", async (c) => {
    const auth = c.get("auth");
    const body = c.req.raw.body;
    try {
      const max = sourceService.maxOriginalUploadBytes;
      if (max === undefined) {
        throw new AppError(503, "ORIGINAL_UPLOAD_UNAVAILABLE", "Large original uploads are not enabled here.");
      }
      const rawSize = c.req.header("x-virality-upload-size") ?? "";
      const sizeBytes = /^\d+$/u.test(rawSize) ? Number(rawSize) : Number.NaN;
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
        throw new AppError(400, "INVALID_FILE", "Declare the original file size in bytes.");
      }
      const contentLength = c.req.header("content-length");
      if (sizeBytes > max || (contentLength !== undefined && Number(contentLength) > max)) {
        throw new AppError(413, "FILE_TOO_LARGE", "That video exceeds the original upload size limit.");
      }
      if (!body || (contentLength !== undefined && Number(contentLength) !== sizeBytes) ||
          c.req.header("content-type")?.toLowerCase() !== "application/octet-stream") {
        throw new AppError(400, "INVALID_FILE", "Send the original file as a binary request body.");
      }
      const rawName = c.req.header("x-virality-upload-name") ?? "";
      let fileName: string;
      try {
        if (!rawName || rawName.length > 4096) throw new Error();
        fileName = decodeURIComponent(rawName);
      } catch {
        throw new AppError(400, "INVALID_FILE", "Provide a valid original file name.");
      }
      const recoveryProjectId = c.req.header("x-virality-recovery-project");
      if (recoveryProjectId) {
        const result = await sourceService.attachOriginalForRecovery({
          userId: auth.user.id, workspaceId: auth.activeWorkspace.id, projectId: recoveryProjectId,
          upload: { fileName, mimeType: "application/octet-stream", sizeBytes, original: { body, signal: c.req.raw.signal } }
        });
        return c.json(result, 201);
      }

      const result = await sourceService.ingestUpload({
        userId: auth.user.id,
        workspaceId: c.req.header("x-virality-workspace") ?? auth.activeWorkspace.id,
        upload: {
          fileName, mimeType: "application/octet-stream", sizeBytes,
          original: { body, signal: c.req.raw.signal }
        }
      });
      return c.json(result, 201);
    } catch (error) {
      if (body && !body.locked) void body.cancel().catch(() => undefined);
      throw error;
    }
  });

  router.get("/:id", async (c) => {
    const auth = c.get("auth");
    const source = await sourceService.getSourceById(c.req.param("id"), auth.user.id);
    return c.json({ source }, 200);
  });

  router.delete("/:id", async (c) => {
    const auth = c.get("auth");
    const result = await sourceService.deleteSource(c.req.param("id"), auth.user.id);
    return c.json(result, 200);
  });

  return router;
}
