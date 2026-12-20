import { assertValidSchemaName, type PgSql, runPgTransaction } from "./pg-client.js";

/**
 * All 16 Virality tables in the greenfield Supabase Postgres schema.
 * Legacy SQLite tables (`users`, `email_verifications`, `sessions`, `team_seats`)
 * are intentionally omitted.
 */
export const PG_TABLE_NAMES = [
  "accounts",
  "workspaces",
  "account_seats",
  "trial_guards",
  "workspace_presets",
  "social_connections",
  "sources",
  "cached_transcripts",
  "projects",
  "analysis_jobs",
  "candidate_moments",
  "clips",
  "publish_jobs",
  "minute_ledger",
  "topup_packs",
  "analytics_events"
] as const;

export type PgTableName = (typeof PG_TABLE_NAMES)[number];

const PG_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_auth_user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    owner_email TEXT NOT NULL UNIQUE,
    active_workspace_id UUID,
    plan TEXT NOT NULL DEFAULT 'free_trial' CHECK (plan IN ('free_trial', 'pro', 'agency')),
    billing_interval TEXT CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'annual')),
    billing_cycle_start TIMESTAMPTZ,
    billing_cycle_end TIMESTAMPTZ,
    extra_seats INTEGER NOT NULL DEFAULT 0 CHECK (extra_seats >= 0),
    hide_waiting_game BOOLEAN NOT NULL DEFAULT false,
    trial_ineligible BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_owner_email_lower ON accounts (LOWER(owner_email));`,

  `CREATE TABLE IF NOT EXISTS workspaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    is_default BOOLEAN NOT NULL DEFAULT false,
    caption_style TEXT NOT NULL DEFAULT 'bold_lime',
    font_family TEXT NOT NULL DEFAULT 'Geist',
    primary_color TEXT NOT NULL DEFAULT '#f8f8f0',
    accent_color TEXT NOT NULL DEFAULT '#c5fa52',
    logo_url TEXT,
    watermark_enabled BOOLEAN NOT NULL DEFAULT true,
    default_clip_type TEXT NOT NULL DEFAULT 'viral_clips',
    aspect_ratio TEXT NOT NULL DEFAULT '9:16',
    duration_mode TEXT NOT NULL DEFAULT 'auto',
    duration_min_sec INTEGER NOT NULL DEFAULT 20,
    duration_max_sec INTEGER NOT NULL DEFAULT 60,
    language TEXT NOT NULL DEFAULT 'en',
    quality_mode TEXT NOT NULL DEFAULT 'balanced',
    auto_hook BOOLEAN NOT NULL DEFAULT true,
    smart_reframing BOOLEAN NOT NULL DEFAULT true,
    ai_music BOOLEAN NOT NULL DEFAULT false,
    split_screen_enabled BOOLEAN NOT NULL DEFAULT false,
    split_screen_preset TEXT,
    split_ratio TEXT NOT NULL DEFAULT '50:50',
    posting_schedule JSONB,
    auto_generate_suggested_at TIMESTAMPTZ,
    auto_generate_enabled BOOLEAN NOT NULL DEFAULT false,
    unchanged_runs_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_workspaces_account_id ON workspaces(account_id);`,

  `DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.table_constraints tc
      WHERE tc.table_schema = current_schema()
        AND tc.table_name = 'accounts'
        AND tc.constraint_name = 'fk_accounts_active_workspace'
    ) THEN
      ALTER TABLE accounts
        ADD CONSTRAINT fk_accounts_active_workspace
        FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL;
    END IF;
  END $$;`,

  `CREATE INDEX IF NOT EXISTS idx_accounts_active_workspace_id ON accounts(active_workspace_id);`,

  `CREATE TABLE IF NOT EXISTS account_seats (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
    active_workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
    invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    accepted_at TIMESTAMPTZ,
    suspended_at TIMESTAMPTZ,
    hide_waiting_game BOOLEAN NOT NULL DEFAULT false,
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    CONSTRAINT chk_account_seats_active_has_identity CHECK (status <> 'active' OR auth_user_id IS NOT NULL)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_account_seats_account_id ON account_seats(account_id);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_account_seats_email_lower ON account_seats (LOWER(email));`,
  `CREATE INDEX IF NOT EXISTS idx_account_seats_active_workspace_id ON account_seats(active_workspace_id);`,

  `CREATE TABLE IF NOT EXISTS trial_guards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    email_normalized TEXT NOT NULL,
    device_id_hash TEXT,
    ip_hash TEXT,
    attempt_used_at TIMESTAMPTZ,
    trial_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_trial_guards_account_id ON trial_guards(account_id);`,
  `CREATE INDEX IF NOT EXISTS idx_trial_guards_email ON trial_guards(email_normalized);`,
  `CREATE INDEX IF NOT EXISTS idx_trial_guards_device ON trial_guards(device_id_hash);`,
  `CREATE INDEX IF NOT EXISTS idx_trial_guards_ip ON trial_guards(ip_hash);`,

  `CREATE TABLE IF NOT EXISTS workspace_presets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    config JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_workspace_presets_workspace_id ON workspace_presets(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS social_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram')),
    account_label TEXT NOT NULL,
    handle TEXT NOT NULL,
    oauth_token_ref TEXT NOT NULL,
    connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_social_connections_workspace_id ON social_connections(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('youtube', 'upload')),
    youtube_url TEXT,
    youtube_video_id TEXT,
    title TEXT NOT NULL,
    thumbnail_url TEXT,
    duration_sec INTEGER NOT NULL,
    file_path TEXT,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'error', 'expired', 'deleted')),
    failure_code TEXT,
    failure_reason TEXT,
    retention_expires_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_sources_workspace_id ON sources(workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_sources_account_id ON sources(account_id);`,

  `CREATE TABLE IF NOT EXISTS cached_transcripts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    covered_start_sec INTEGER NOT NULL,
    covered_end_sec INTEGER NOT NULL,
    cues JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_cached_transcripts_source_id ON cached_transcripts(source_id);`,

  `CREATE TABLE IF NOT EXISTS projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    is_trial BOOLEAN NOT NULL DEFAULT false,
    status TEXT NOT NULL DEFAULT 'configuring',
    config JSONB,
    expires_at TIMESTAMPTZ,
    source_retention_expires_at TIMESTAMPTZ,
    clip_retention_expires_at TIMESTAMPTZ,
    user_altered_run BOOLEAN NOT NULL DEFAULT false,
    run_evaluated BOOLEAN NOT NULL DEFAULT false,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_projects_workspace_id ON projects(workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_projects_account_id ON projects(account_id);`,
  `CREATE INDEX IF NOT EXISTS idx_projects_source_id ON projects(source_id);`,

  `CREATE TABLE IF NOT EXISTS analysis_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    config JSONB NOT NULL,
    timeframe_start_sec INTEGER NOT NULL,
    timeframe_end_sec INTEGER NOT NULL,
    reused_minutes INTEGER NOT NULL DEFAULT 0,
    billed_minutes INTEGER NOT NULL DEFAULT 0,
    reserved_minutes INTEGER NOT NULL DEFAULT 0,
    settled_minutes INTEGER NOT NULL DEFAULT 0,
    billing_meta JSONB,
    status TEXT NOT NULL DEFAULT 'queued',
    friendly_stage TEXT NOT NULL DEFAULT 'Queued',
    technical_detail TEXT,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    queue_tier TEXT NOT NULL DEFAULT 'free',
    queue_position INTEGER NOT NULL DEFAULT 1,
    eta_seconds INTEGER NOT NULL DEFAULT 0,
    is_congested BOOLEAN NOT NULL DEFAULT false,
    failure_reason TEXT,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_project_id ON analysis_jobs(project_id);`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_workspace_id ON analysis_jobs(workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_account_id ON analysis_jobs(account_id);`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_status_seq ON analysis_jobs(status, queue_tier, created_at, seq);`,

  `CREATE TABLE IF NOT EXISTS candidate_moments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES analysis_jobs(id) ON DELETE CASCADE,
    rank_order INTEGER NOT NULL,
    start_sec DOUBLE PRECISION NOT NULL,
    end_sec DOUBLE PRECISION NOT NULL,
    suggested_start_sec DOUBLE PRECISION,
    suggested_end_sec DOUBLE PRECISION,
    auto_fixed BOOLEAN NOT NULL DEFAULT false,
    fix_confidence TEXT NOT NULL DEFAULT 'none',
    fix_note TEXT,
    summary TEXT NOT NULL,
    one_line_reason TEXT NOT NULL,
    weak_trait_warning TEXT,
    overall_score INTEGER NOT NULL,
    strength_label TEXT NOT NULL,
    hook_score INTEGER NOT NULL,
    retention_score INTEGER NOT NULL,
    emotion_score INTEGER NOT NULL,
    clarity_score INTEGER NOT NULL,
    trend_score INTEGER NOT NULL,
    is_weaker_candidate BOOLEAN NOT NULL DEFAULT false,
    selected BOOLEAN NOT NULL DEFAULT true,
    transcript_excerpt TEXT NOT NULL DEFAULT ''
  );`,

  `CREATE INDEX IF NOT EXISTS idx_candidate_moments_project_id ON candidate_moments(project_id);`,
  `CREATE INDEX IF NOT EXISTS idx_candidate_moments_job_id ON candidate_moments(job_id);`,

  `CREATE TABLE IF NOT EXISTS clips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    moment_id UUID REFERENCES candidate_moments(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    start_sec DOUBLE PRECISION NOT NULL,
    end_sec DOUBLE PRECISION NOT NULL,
    caption_cues JSONB NOT NULL DEFAULT '[]'::jsonb,
    crop_offset_x DOUBLE PRECISION NOT NULL DEFAULT 0,
    appearance JSONB NOT NULL DEFAULT '{}'::jsonb,
    resolution TEXT NOT NULL DEFAULT '720p',
    watermarked BOOLEAN NOT NULL DEFAULT true,
    render_status TEXT NOT NULL DEFAULT 'queued',
    auto_retry_count INTEGER NOT NULL DEFAULT 0,
    render_error TEXT,
    approval_status TEXT NOT NULL DEFAULT 'ready',
    media_url TEXT,
    media_bytes BYTEA,
    vtt_content TEXT,
    retention_expires_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `ALTER TABLE clips ADD COLUMN IF NOT EXISTS render_revision UUID, ADD COLUMN IF NOT EXISTS render_key TEXT;`,
  `ALTER TABLE clips
    ADD COLUMN IF NOT EXISTS framing_override JSONB,
    ADD COLUMN IF NOT EXISTS banner_text TEXT,
    ADD COLUMN IF NOT EXISTS framing_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS framing_snapshot JSONB,
    ADD COLUMN IF NOT EXISTS framing_revision INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS needs_rerender BOOLEAN NOT NULL DEFAULT false;`,
  `CREATE INDEX IF NOT EXISTS idx_clips_render_key ON clips(project_id, render_key) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_clips_project_id ON clips(project_id);`,
  `CREATE INDEX IF NOT EXISTS idx_clips_workspace_id ON clips(workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_clips_moment_id ON clips(moment_id);`,

  `CREATE TABLE IF NOT EXISTS publish_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clip_id UUID REFERENCES clips(id) ON DELETE SET NULL,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram')),
    destination_label TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    hashtags JSONB NOT NULL DEFAULT '[]'::jsonb,
    scheduled_for TIMESTAMPTZ,
    recommended_time TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    external_post_id TEXT,
    published_at TIMESTAMPTZ,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_publish_jobs_workspace_id ON publish_jobs(workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_publish_jobs_clip_id ON publish_jobs(clip_id);`,

  `CREATE TABLE IF NOT EXISTS minute_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    job_id UUID,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('monthly_grant', 'monthly_expire', 'topup_grant', 'topup_expire', 'reserve', 'settle', 'refund')),
    bucket TEXT NOT NULL CHECK (bucket IN ('monthly', 'topup')),
    minutes_delta INTEGER NOT NULL,
    expires_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_minute_ledger_account_id ON minute_ledger(account_id);`,
  `CREATE INDEX IF NOT EXISTS idx_minute_ledger_job_id ON minute_ledger(job_id);`,

  `CREATE TABLE IF NOT EXISTS topup_packs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    pack_code TEXT NOT NULL,
    total_minutes INTEGER NOT NULL,
    remaining_minutes INTEGER NOT NULL CHECK (remaining_minutes >= 0),
    price_cents INTEGER NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_topup_packs_account_id ON topup_packs(account_id);`,

  `CREATE TABLE IF NOT EXISTS analytics_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID REFERENCES accounts(id) ON DELETE CASCADE,
    workspace_id UUID,
    project_id UUID,
    event_name TEXT NOT NULL,
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_analytics_events_name ON analytics_events(event_name);`,
  `CREATE INDEX IF NOT EXISTS idx_analytics_events_account_id ON analytics_events(account_id);`
];

const LEGACY_DROP_TABLES = [
  "sessions",
  "email_verifications",
  "team_seats",
  "users"
] as const;

export interface ApplyPgSchemaOptions {
  schema?: string;
}

/**
 * Applies the greenfield Postgres schema idempotently to `schema` (default `public`),
 * enabling Row Level Security and revoking `PUBLIC`, `anon`, and `authenticated`
 * table grants on every table.
 */
const SCHEMA_DDL_LOCK_ID = 928374615;

export async function applyPgSchema(
  sql: PgSql,
  options: ApplyPgSchemaOptions = {}
): Promise<void> {
  const schema = assertValidSchemaName(options.schema ?? "public");

  await runPgTransaction(sql, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${SCHEMA_DDL_LOCK_ID})`;
    await tx.unsafe(`SET LOCAL search_path TO "${schema}", auth`);

    for (const statement of PG_SCHEMA_STATEMENTS) {
      await tx.unsafe(statement);
    }

    for (const table of PG_TABLE_NAMES) {
      await tx.unsafe(`ALTER TABLE "${schema}"."${table}" ENABLE ROW LEVEL SECURITY;`);
      await tx.unsafe(
        `REVOKE ALL ON TABLE "${schema}"."${table}" FROM PUBLIC, anon, authenticated;`
      );
    }
  });
}

/**
 * Drops all Virality tables (and any legacy SQLite-era table names) in `schema`
 * and recreates the clean-slate Postgres schema.
 */
export async function resetPgSchema(
  sql: PgSql,
  options: ApplyPgSchemaOptions = {}
): Promise<void> {
  const schema = assertValidSchemaName(options.schema ?? "public");

  await runPgTransaction(sql, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${SCHEMA_DDL_LOCK_ID})`;
    for (const table of [...PG_TABLE_NAMES].reverse()) {
      await tx.unsafe(`DROP TABLE IF EXISTS "${schema}"."${table}" CASCADE;`);
    }
    for (const legacyTable of LEGACY_DROP_TABLES) {
      await tx.unsafe(`DROP TABLE IF EXISTS "${schema}"."${legacyTable}" CASCADE;`);
    }
  });

  await applyPgSchema(sql, { schema });
}
