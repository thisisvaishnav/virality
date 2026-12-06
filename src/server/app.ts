import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { openDatabase, type AppDatabase } from "./db/database.js";
import type {
  BillingPort,
  Clock,
  EmailPort,
  MediaUploadPort,
  RenderPort,
  SocialPublishPort,
  TranscriptionScoringPort,
  YouTubeMetadataPort
} from "./adapters/ports.js";
import {
  StubBillingAdapter,
  StubEmailAdapter,
  StubMediaUploadAdapter,
  StubRenderAdapter,
  StubSocialPublishAdapter,
  StubTranscriptionScoringAdapter,
  StubYouTubeMetadataAdapter,
  SystemClock
} from "./adapters/stubs.js";
import { AnalyticsService } from "./services/analytics.js";
import { AnalysisService } from "./services/analysis.js";
import { AuthService } from "./services/auth.js";
import { BillingService } from "./services/billing.js";
import { AppError } from "./services/errors.js";
import { LedgerService } from "./services/ledger.js";
import { QueueService, type QueueOptions } from "./services/queue.js";
import { PublishingService } from "./services/publishing.js";
import { RenderService } from "./services/render.js";
import { SourceService } from "./services/source.js";
import { TrialService } from "./services/trial.js";
import { WorkspaceService } from "./services/workspace.js";
import type { TrustClaimsDto } from "../shared/types.js";
import { createAnalyticsRoutes } from "./routes/analytics.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createClipRoutes } from "./routes/clips.js";
import { createJobRoutes } from "./routes/jobs.js";
import { createProjectRoutes } from "./routes/projects.js";
import { createPublicRoutes } from "./routes/public.js";
import { createBoardRoutes } from "./routes/publishing.js";
import { createSourceRoutes } from "./routes/sources.js";
import { createWorkspaceRoutes } from "./routes/workspaces.js";

export interface AppServices {
  db: AppDatabase;
  clock: Clock;
  youtubeMetadata: YouTubeMetadataPort;
  mediaUpload: MediaUploadPort;
  transcriptionScoring: TranscriptionScoringPort;
  render: RenderPort;
  email: EmailPort;
  socialPublish: SocialPublishPort;
  billing: BillingPort;
  analytics: AnalyticsService;
  workspaces: WorkspaceService;
  ledger: LedgerService;
  billingService: BillingService;
  source: SourceService;
  analysis: AnalysisService;
  queue: QueueService;
  renderService: RenderService;
  publishingService: PublishingService;
  trial: TrialService;
  auth: AuthService;
  trustClaims: TrustClaimsDto;
}

export interface AppOverrides {
  dbPath?: string;
  db?: AppDatabase;
  clock?: Clock;
  youtubeMetadata?: YouTubeMetadataPort;
  mediaUpload?: MediaUploadPort;
  transcriptionScoring?: TranscriptionScoringPort;
  render?: RenderPort;
  email?: EmailPort;
  socialPublish?: SocialPublishPort;
  billing?: BillingPort;
  trustClaims?: Partial<TrustClaimsDto>;
  queueOptions?: QueueOptions;
  clientDistDir?: string;
  enableDevOutbox?: boolean;
}

export interface AppInstance {
  app: Hono;
  services: AppServices;
  close: () => void;
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

export function createApp(overrides: AppOverrides = {}): AppInstance {
  const ownsDb = !overrides.db;
  const db = overrides.db ?? openDatabase(overrides.dbPath ?? ":memory:");
  const clock = overrides.clock ?? new SystemClock();
  const youtubeMetadata = overrides.youtubeMetadata ?? new StubYouTubeMetadataAdapter();
  const mediaUpload = overrides.mediaUpload ?? new StubMediaUploadAdapter();
  const transcriptionScoring =
    overrides.transcriptionScoring ?? new StubTranscriptionScoringAdapter();
  const render = overrides.render ?? new StubRenderAdapter();
  const email = overrides.email ?? new StubEmailAdapter(clock);
  const socialPublish = overrides.socialPublish ?? new StubSocialPublishAdapter(clock);
  const billing = overrides.billing ?? new StubBillingAdapter();

  const analytics = new AnalyticsService(db, clock);
  const trial = new TrialService(db, clock);
  const workspaces = new WorkspaceService(db, clock, analytics, socialPublish, email);
  const ledger = new LedgerService(db, clock);
  const billingService = new BillingService(db, billing, ledger, analytics, clock, email);
  const source = new SourceService(
    db,
    clock,
    youtubeMetadata,
    mediaUpload,
    workspaces,
    ledger,
    analytics,
    trial
  );
  const analysis = new AnalysisService(
    db,
    clock,
    transcriptionScoring,
    source,
    ledger,
    analytics,
    trial,
    email
  );
  const auth = new AuthService(db, clock, email, workspaces, analytics, trial);
  const queue = new QueueService(
    db,
    clock,
    analysis,
    source,
    analytics,
    auth,
    overrides.queueOptions
  );
  const renderService = new RenderService(
    db,
    clock,
    render,
    source,
    ledger,
    analytics,
    trial,
    workspaces
  );
  queue.setOnAnalysisCompleted(({ projectId, userId, workspaceId, isTrial, qualifyingCount }) => {
    if (isTrial || qualifyingCount === 0) {
      return;
    }
    const ws = workspaces.findByIdForUser(workspaceId, userId);
    if (ws?.autoGenerateEnabled) {
      renderService.startRenderBatch({
        projectId,
        userId,
        topN: Math.min(3, qualifyingCount)
      });
    }
  });
  const publishingService = new PublishingService({
    db,
    clock,
    socialPublish,
    workspaces,
    sourceService: source,
    queueService: queue,
    trial,
    analytics
  });
  const trustClaims: TrustClaimsDto = {
    noModelTraining:
      overrides.trustClaims?.noModelTraining ??
      (process.env.VIRALITY_NO_TRAINING_VERIFIED !== "false" &&
        process.env.VIRALITY_NO_TRAINING_VERIFIED !== "0"),
    deleteAnytime: overrides.trustClaims?.deleteAnytime ?? true,
    noCardRequired: overrides.trustClaims?.noCardRequired ?? true
  };

  const services: AppServices = {
    db,
    clock,
    youtubeMetadata,
    mediaUpload,
    transcriptionScoring,
    render,
    email,
    socialPublish,
    billing,
    analytics,
    workspaces,
    ledger,
    billingService,
    source,
    analysis,
    queue,
    renderService,
    publishingService,
    trial,
    auth,
    trustClaims
  };

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {})
          }
        },
        err.status as ContentfulStatusCode
      );
    }
    if (err instanceof ZodError) {
      return c.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request parameters.",
            details: err.flatten()
          }
        },
        400
      );
    }
    return c.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "Unexpected server error."
        }
      },
      500
    );
  });

  app.get("/api/health", (c) => {
    return c.json({ ok: true, time: clock.now().toISOString() }, 200);
  });

  app.route(
    "/api/public",
    createPublicRoutes({ youtubeMetadata, analytics, trustClaims, authService: auth })
  );
  app.route("/api/auth", createAuthRoutes(auth));
  app.route("/api/billing", createBillingRoutes(auth, billingService));
  app.route("/api/workspaces", createWorkspaceRoutes(auth, workspaces));
  app.route("/api/sources", createSourceRoutes(auth, source));
  app.route(
    "/api/projects",
    createProjectRoutes(auth, source, analysis, renderService, queue, workspaces)
  );
  app.route("/api/clips", createClipRoutes(auth, renderService, publishingService));
  app.route("/api/board", createBoardRoutes(auth, publishingService));
  app.route("/api/analytics", createAnalyticsRoutes(auth, analytics));
  app.route("/api/jobs", createJobRoutes(auth, queue));

  const devOutboxEnabled =
    overrides.enableDevOutbox ?? process.env.NODE_ENV !== "production";
  if (devOutboxEnabled) {
    app.get("/api/dev/outbox", (c) => {
      const to = c.req.query("to")?.trim().toLowerCase();
      const items = to
        ? email.outbox.filter((item) => item.to.toLowerCase() === to)
        : email.outbox;
      return c.json({ emails: items }, 200);
    });
  }

  app.all("/api/*", (c) => {
    return c.json(
      { error: { code: "NOT_FOUND", message: `API route not found: ${c.req.path}` } },
      404
    );
  });

  const clientDistDir = resolve(
    overrides.clientDistDir ?? join(process.cwd(), "dist", "client")
  );
  if (existsSync(clientDistDir)) {
    app.get("*", (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const safeRel = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
      const candidatePath = resolve(clientDistDir, `.${safeRel}`);
      const indexPath = join(clientDistDir, "index.html");

      if (
        candidatePath.startsWith(clientDistDir) &&
        existsSync(candidatePath) &&
        !candidatePath.endsWith("/")
      ) {
        try {
          const content = readFileSync(candidatePath);
          const mime = MIME_BY_EXT[extname(candidatePath)] ?? "application/octet-stream";
          return c.body(content, 200, { "content-type": mime });
        } catch {
          // Fall back to SPA index.html
        }
      }

      if (existsSync(indexPath)) {
        const html = readFileSync(indexPath, "utf-8");
        return c.html(html, 200);
      }

      return c.text("Not Found", 404);
    });
  }

  return {
    app,
    services,
    close: () => {
      renderService.shutdown();
      queue.stop();
      if (ownsDb) {
        db.close();
      }
    }
  };
}
