import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { browserRouteTitle } from "../shared/browser-routes.js";
import { canonicalDashboardUrl } from "../shared/dashboard-path.js";
import { getAppUrl, getSupabasePublicConfig, getSupabaseSecretKey } from "./db/env.js";
import type { PgSql } from "./db/pg-client.js";
import { serveBrowserAsset, type AssetsFetcher } from "./browser-assets.js";
import type {
  AuthAdminPort,
  BillingPort,
  ClipMediaStoragePort,
  Clock,
  EmailPort,
  JwtVerifier,
  MediaUploadPort,
  RenderPort,
  SourceFramePort,
  SocialPublishPort,
  StagedYouTubeIngest,
  TranscriptionScoringPort,
  YouTubeMetadataPort
} from "./adapters/ports.js";
import {
  StubBillingAdapter,
  StubEmailAdapter,
  StubJwtVerifier,
  StubMediaUploadAdapter,
  StubRenderAdapter,
  StubSocialPublishAdapter,
  StubTranscriptionScoringAdapter,
  StubYouTubeMetadataAdapter,
  SystemClock
} from "./adapters/stubs.js";
import {
  createSupabaseJwtVerifier,
  SupabaseAuthAdminAdapter
} from "./adapters/supabase-auth.js";
import { AnalyticsService } from "./services/analytics.js";
import { MEDIA_UNAVAILABLE_MESSAGE, YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE } from "../shared/media-availability.js";
import { makeAuthorizedYouTubeSourceLookup } from "./adapters/node-source-resolver.js";
import { AnalysisService } from "./services/analysis.js";
import { BillingService } from "./services/billing.js";
import { AppError } from "./services/errors.js";
import { LedgerService } from "./services/ledger.js";
import { PgAuthService } from "./services/pg-auth.js";
import { PgClipMediaStorageAdapter } from "./services/pg-clip-storage.js";
import { QueueService, type QueueOptions } from "./services/queue.js";
import { PublishingService } from "./services/publishing.js";
import { RenderService } from "./services/render.js";
import { protectSharedAuthIdentities, preproductionIdentityReadOnly } from "./adapters/preproduction-auth.js";
import { SourceService } from "./services/source.js";
import { TrialService } from "./services/trial.js";
import { WorkspaceService } from "./services/workspace.js";
import type { TrustClaimsDto } from "../shared/types.js";
import { createAnalyticsRoutes } from "./routes/analytics.js";
import { createAccountRoutes } from "./routes/account.js";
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
  pg: PgSql | null;
  clock: Clock;
  youtubeMetadata: YouTubeMetadataPort;
  mediaUpload: MediaUploadPort;
  transcriptionScoring: TranscriptionScoringPort;
  render: RenderPort;
  clipMediaStorage: ClipMediaStoragePort;
  email: EmailPort;
  socialPublish: SocialPublishPort;
  billing: BillingPort;
  jwtVerifier: JwtVerifier;
  authAdmin: AuthAdminPort | null;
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
  pgAuth: PgAuthService | null;
  trustClaims: TrustClaimsDto;
  supabaseConfig: { url: string; publishableKey: string };
}

export interface AppOverrides {
  pg?: PgSql | null;
  appUrl?: string;
  clock?: Clock;
  youtubeMetadata?: YouTubeMetadataPort;
  mediaUpload?: MediaUploadPort;
  transcriptionScoring?: TranscriptionScoringPort;
  render?: RenderPort;
  sourceFrame?: SourceFramePort;
  clipMediaStorage?: ClipMediaStoragePort;
  email?: EmailPort;
  socialPublish?: SocialPublishPort;
  billing?: BillingPort;
  jwtVerifier?: JwtVerifier;
  authAdmin?: AuthAdminPort;
  supabaseConfig?: { url: string; publishableKey: string };
  trustClaims?: Partial<TrustClaimsDto>;
  queueOptions?: QueueOptions;
  clientDistDir?: string;
  assetsFetcher?: AssetsFetcher | null;
  enableDevOutbox?: boolean;
  mediaGenerationAvailable?: boolean;
  youtubeGenerationAvailable?: false;
  stagedYouTube?: StagedYouTubeIngest;
  publisherCanary?: import("./adapters/hosted-publisher-canary.js").PublisherCanaryScope;
  allowFixtureIntegrations?: false;
  env?: Record<string, string | undefined>;
}

export interface AppInstance {
  app: Hono;
  services: AppServices;
  waitForBackgroundTasks: () => Promise<void>;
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
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

function unavailableMedia(): never {
  throw new AppError(503, "MEDIA_UNAVAILABLE", MEDIA_UNAVAILABLE_MESSAGE);
}

export function createApp(overrides: AppOverrides = {}): AppInstance {
  const clock = overrides.clock ?? new SystemClock();
  const env = overrides.env ?? (typeof process !== "undefined" ? process.env : {});
  const mediaGenerationAvailable = overrides.mediaGenerationAvailable ?? (
    env.NODE_ENV !== "production" ||
    Boolean(overrides.youtubeMetadata && overrides.mediaUpload && overrides.transcriptionScoring && overrides.render)
  );
  const youtubeGenerationAvailable = mediaGenerationAvailable && overrides.youtubeGenerationAvailable !== false;
  const publisherCanary = env.NODE_ENV === "production" && overrides.stagedYouTube?.resolveSourceUrl &&
    overrides.render?.authorizeYouTubeSource
    ? overrides.publisherCanary : undefined;
  const publicSections = overrides.stagedYouTube?.publicSections === true && overrides.youtubeMetadata === overrides.stagedYouTube.metadata &&
    !overrides.youtubeMetadata.acquireMedia;
  const stagedYouTube = publicSections && mediaGenerationAvailable ? overrides.stagedYouTube : (env.NODE_ENV !== "production" || publisherCanary) && mediaGenerationAvailable &&
    !youtubeGenerationAvailable ? overrides.stagedYouTube : undefined;
  const activePublisherCanary = stagedYouTube ? publisherCanary : undefined;
  const unavailableYouTube = (): never => {
    if (!mediaGenerationAvailable) return unavailableMedia();
    throw new AppError(503, "YOUTUBE_CLIPPING_UNAVAILABLE", YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE, { manualUploadFallback: true });
  };
  const youtubeMetadata: YouTubeMetadataPort = youtubeGenerationAvailable
    ? overrides.youtubeMetadata ?? new StubYouTubeMetadataAdapter()
    : { inspectUrl: async () => unavailableYouTube() };
  const mediaUpload = mediaGenerationAvailable
    ? overrides.mediaUpload ?? new StubMediaUploadAdapter()
    : { inspectUpload: async () => unavailableMedia() };
  const transcriptionScoring: TranscriptionScoringPort = mediaGenerationAvailable
    ? overrides.transcriptionScoring ?? new StubTranscriptionScoringAdapter()
    : { analyze: async () => unavailableMedia() };
  const render: RenderPort = mediaGenerationAvailable
    ? overrides.render ?? new StubRenderAdapter()
    : { renderClip: async () => unavailableMedia() };
  const email = overrides.email ?? new StubEmailAdapter(clock);
  const socialPublish = overrides.socialPublish ?? new StubSocialPublishAdapter(clock);
  const billing = overrides.billing ?? new StubBillingAdapter();

  const pg = overrides.pg ?? null;
  const allowFixtureIntegrations = overrides.allowFixtureIntegrations !== false &&
    env.NODE_ENV !== "production" && !overrides.assetsFetcher;
  const providerAvailability = {
    billing: allowFixtureIntegrations || !(billing instanceof StubBillingAdapter),
    socialPublishing: allowFixtureIntegrations || !(socialPublish instanceof StubSocialPublishAdapter)
  };
  const appUrl = (overrides.appUrl ?? getAppUrl(env)).replace(/\/+$/, "");
  const envPublicConfig = getSupabasePublicConfig(env);
  const supabaseConfig = {
    url: overrides.supabaseConfig?.url ?? envPublicConfig.url,
    publishableKey:
      overrides.supabaseConfig?.publishableKey ?? envPublicConfig.publishableKey
  };
  const jwtVerifier: JwtVerifier =
    overrides.jwtVerifier ??
    (supabaseConfig.url
      ? createSupabaseJwtVerifier(supabaseConfig.url)
      : new StubJwtVerifier());
  const supabaseSecretKey = getSupabaseSecretKey(env);
  const sharedIdentitiesReadOnly = Boolean(env.VIRALITY_DATABASE_SCHEMA && env.VIRALITY_DATABASE_SCHEMA !== "public");
  const configuredAuthAdmin: AuthAdminPort | null =
    overrides.authAdmin ??
    (supabaseConfig.url && supabaseSecretKey
      ? new SupabaseAuthAdminAdapter(supabaseConfig.url, supabaseSecretKey)
      : null);
  const authAdmin = sharedIdentitiesReadOnly && configuredAuthAdmin
    ? protectSharedAuthIdentities(configuredAuthAdmin) : configuredAuthAdmin;
  const pgAuth = pg ? new PgAuthService(pg, clock, authAdmin) : null;
  const clipMediaStorage =
    overrides.clipMediaStorage ?? new PgClipMediaStorageAdapter(pg);

  const analytics = new AnalyticsService(pg, clock);
  const trial = new TrialService(pg, clock);
  const workspaces = new WorkspaceService(
    pg,
    clock,
    analytics,
    providerAvailability.socialPublishing ? socialPublish : undefined,
    email,
    authAdmin,
    appUrl
  );
  const ledger = new LedgerService(pg, clock);
  const billingService = new BillingService(
    pg,
    providerAvailability.billing ? billing : null,
    ledger,
    analytics,
    clock,
    authAdmin,
    appUrl
  );
  const source = new SourceService(
    pg,
    clock,
    youtubeMetadata,
    mediaUpload,
    workspaces,
    ledger,
    analytics,
    trial,
    stagedYouTube,
    mediaGenerationAvailable ? overrides.sourceFrame : undefined
  );
  const analysis = new AnalysisService(
    pg,
    clock,
    transcriptionScoring,
    source,
    ledger,
    analytics,
    trial,
    email,
    pg && stagedYouTube && (stagedYouTube.captions || stagedYouTube.audio) && transcriptionScoring.supportsYouTubeTranscripts ? {
      captions: stagedYouTube.captions ?? { getCaptions: async () => null },
      audio: stagedYouTube.audio,
      resolve: makeAuthorizedYouTubeSourceLookup(pg, stagedYouTube.permission, () => clock.now(), publisherCanary?.allowsAccount)
    } : undefined
  );
  const queue = new QueueService(
    pg,
    clock,
    analysis,
    source,
    analytics,
    overrides.queueOptions
  );
  const renderService = new RenderService(
    pg,
    clock,
    render,
    clipMediaStorage,
    source,
    ledger,
    analytics,
    trial,
    analysis.getCachedCues.bind(analysis),
    workspaces,
    Boolean(stagedYouTube && render.authorizeYouTubeSource)
  );
  queue.setOnAnalysisCompleted(
    async ({ projectId, userId, workspaceId, isTrial, qualifyingCount }) => {
      if (isTrial || qualifyingCount === 0) {
        return;
      }
      const ws = await workspaces.findByIdForUser(workspaceId, userId);
      if (ws?.autoGenerateEnabled) {
        await renderService.startRenderBatch({
          projectId,
          userId,
          topN: Math.min(3, qualifyingCount)
        });
      }
    }
  );
  const publishingService = new PublishingService({
    pg,
    clock,
    socialPublish: providerAvailability.socialPublishing ? socialPublish : null,
    workspaces,
    sourceService: source,
    queueService: queue,
    trial,
    analytics
  });
  const trustClaims: TrustClaimsDto = {
    noModelTraining:
      overrides.trustClaims?.noModelTraining ??
      (env.VIRALITY_NO_TRAINING_VERIFIED !== "false" &&
        env.VIRALITY_NO_TRAINING_VERIFIED !== "0"),
    deleteAnytime: overrides.trustClaims?.deleteAnytime ?? true,
    noCardRequired: overrides.trustClaims?.noCardRequired ?? true
  };

  const services: AppServices = {
    pg,
    clock,
    youtubeMetadata,
    mediaUpload,
    transcriptionScoring,
    render,
    clipMediaStorage,
    email,
    socialPublish,
    billing,
    jwtVerifier,
    authAdmin,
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
    pgAuth,
    trustClaims,
    supabaseConfig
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

  // Reject before parsing an upload, creating a project, editing a clip, or reserving minutes.
  // Unavailable adapters above also protect any work already queued on this deployment.
  if (!youtubeGenerationAvailable || youtubeMetadata.acquireMedia || publicSections) {
    app.post("/api/public/youtube-metadata", () => unavailableYouTube());
  }
  if (!youtubeGenerationAvailable) {
    if (!stagedYouTube) {
      for (const route of ["/api/sources/youtube/inspect", "/api/sources/youtube"]) {
        app.post(route, () => unavailableYouTube());
      }
    }
  }
  if (!mediaGenerationAvailable) {
    const mediaPostRoutes = [
      "/api/sources/upload",
      "/api/sources/upload-original",
      "/api/projects/:id/analyze",
      "/api/projects/:id/framing-preview",
      "/api/projects/:id/render",
      "/api/clips/:id/retry",
      "/api/clips/:id/rerender"
    ];
    for (const route of mediaPostRoutes) app.post(route, () => unavailableMedia());
    app.patch("/api/clips/:id", () => unavailableMedia());
  }

  if (sharedIdentitiesReadOnly) {
    app.on("DELETE", ["/api/account", "/api/account/"], () => preproductionIdentityReadOnly());
    app.on(["POST", "DELETE"], ["/api/workspaces/seats", "/api/workspaces/seats/*"], () => preproductionIdentityReadOnly());
  }

  const authDeps = { jwtVerifier, pgAuth };

  app.route(
    "/api/public",
    createPublicRoutes({
      youtubeMetadata,
      analytics,
      trustClaims,
      providerAvailability,
      supabaseConfig,
      mediaGenerationAvailable,
      youtubeGenerationAvailable,
      authorizedYouTubeGenerationAvailable: !publisherCanary && Boolean(stagedYouTube && render.authorizeYouTubeSource),
      publisherSourceAvailable: !publisherCanary && Boolean(stagedYouTube?.resolveSourceUrl && render.authorizeYouTubeSource),
      publisherCanaryAvailable: Boolean(activePublisherCanary),
      maxUploadBytes: source.maxUploadBytes,
      originalUploadMaxBytes: source.maxOriginalUploadBytes,
      export4kAvailable: render.supports4k,
      framingStudioAvailable: mediaGenerationAvailable,
      referenceFramesAvailable: mediaGenerationAvailable && Boolean(overrides.sourceFrame) && !allowFixtureIntegrations,
      framingVideoPreviewAvailable: mediaGenerationAvailable && Boolean(render.previewStoredMoment || render.previewYouTubeMoment),
      pg,
      clock
    })
  );
  app.route("/api/auth", createAuthRoutes(authDeps));
  app.route("/api/account", createAccountRoutes(authDeps));
  app.route("/api/billing", createBillingRoutes(authDeps, billingService));
  app.route("/api/workspaces", createWorkspaceRoutes(authDeps, workspaces));
  app.route("/api/sources", createSourceRoutes(authDeps, source, publisherCanary));
  app.route(
    "/api/projects",
    createProjectRoutes(authDeps, source, analysis, renderService, queue, workspaces)
  );
  app.route("/api/clips", createClipRoutes(authDeps, renderService, publishingService));
  app.route("/api/board", createBoardRoutes(authDeps, publishingService));
  app.route("/api/analytics", createAnalyticsRoutes(authDeps, analytics));
  app.route("/api/jobs", createJobRoutes(authDeps, queue));

  const devOutboxEnabled =
    overrides.enableDevOutbox ?? env.NODE_ENV !== "production";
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

  if (overrides.assetsFetcher) {
    const assetsFetcher = overrides.assetsFetcher;
    app.all("*", (c) => serveBrowserAsset(c.req.raw, c.req.path, assetsFetcher));
  } else if (overrides.assetsFetcher === undefined) {
    const clientDistDir = resolve(
      overrides.clientDistDir ?? join(process.cwd(), "dist", "client")
    );
    if (existsSync(clientDistDir)) {
      app.get("*", (c) => {
        const canonical = canonicalDashboardUrl(c.req.path);
        if (canonical !== c.req.path) {
          return c.redirect(canonical + new URL(c.req.url).search, 308);
        }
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
            if (mime === "video/mp4") {
              const total = content.length;
              const headers = { "content-type": mime, "accept-ranges": "bytes" };
              const range = c.req.header("range");
              if (!range) return c.body(content, 200, { ...headers, "content-length": String(total) });
              const match = /^bytes=(\d*)-(\d*)$/u.exec(range.trim());
              const invalid = () => new Response(null, {
                status: 416, headers: { ...headers, "content-range": `bytes */${total}` }
              });
              if (!match || (!match[1] && !match[2])) return invalid();
              const first = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
              const last = match[1] && match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
              if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
                first < 0 || first > last || first >= total) return invalid();
              return c.body(content.subarray(first, last + 1), 206, {
                ...headers, "content-length": String(last - first + 1), "content-range": `bytes ${first}-${last}/${total}`
              });
            }
            return c.body(content, 200, { "content-type": mime });
          } catch {
            // Fall back to SPA index.html
          }
        }

        const title = browserRouteTitle(c.req.path);
        if ((title || !extname(c.req.path)) && existsSync(indexPath)) {
          const html = readFileSync(indexPath, "utf-8");
          return c.html(html, title ? 200 : 404);
        }

        return c.text("Not Found", 404);
      });
    }
  }

  return {
    app,
    services,
    waitForBackgroundTasks: async () => {
      for (let i = 0; i < 16; i += 1) {
        await queue.waitForIdle();
        await renderService.waitForIdle();
      }
    },
    close: () => {
      renderService.shutdown();
      queue.stop();
    }
  };
}
