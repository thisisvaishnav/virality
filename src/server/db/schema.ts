import type { DatabaseSync } from "node:sqlite";

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    email_verified_at TEXT,
    plan TEXT NOT NULL DEFAULT 'free_trial' CHECK (plan IN ('free_trial', 'pro', 'agency')),
    billing_interval TEXT CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'annual')),
    billing_cycle_start TEXT,
    billing_cycle_end TEXT,
    extra_seats INTEGER NOT NULL DEFAULT 0,
    hide_waiting_game INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS email_verifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    pending_source_url TEXT,
    pending_source_meta_json TEXT,
    expires_at TEXT NOT NULL,
    verified_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_email_verifications_user_id ON email_verifications(user_id);`,

  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    caption_style TEXT NOT NULL DEFAULT 'bold_lime',
    font_family TEXT NOT NULL DEFAULT 'Geist',
    primary_color TEXT NOT NULL DEFAULT '#f8f8f0',
    accent_color TEXT NOT NULL DEFAULT '#c5fa52',
    logo_url TEXT,
    watermark_enabled INTEGER NOT NULL DEFAULT 1,
    default_clip_type TEXT NOT NULL DEFAULT 'viral_clips',
    aspect_ratio TEXT NOT NULL DEFAULT '9:16',
    duration_mode TEXT NOT NULL DEFAULT 'auto',
    duration_min_sec INTEGER NOT NULL DEFAULT 20,
    duration_max_sec INTEGER NOT NULL DEFAULT 60,
    language TEXT NOT NULL DEFAULT 'en',
    quality_mode TEXT NOT NULL DEFAULT 'balanced',
    auto_hook INTEGER NOT NULL DEFAULT 1,
    smart_reframing INTEGER NOT NULL DEFAULT 1,
    ai_music INTEGER NOT NULL DEFAULT 0,
    split_screen_enabled INTEGER NOT NULL DEFAULT 0,
    split_screen_preset TEXT,
    split_ratio TEXT NOT NULL DEFAULT '50:50',
    posting_schedule_json TEXT,
    auto_generate_suggested_at TEXT,
    auto_generate_enabled INTEGER NOT NULL DEFAULT 0,
    unchanged_runs_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_workspaces_owner_user_id ON workspaces(owner_user_id);`,

  `CREATE TABLE IF NOT EXISTS team_seats (
    id TEXT PRIMARY KEY,
    account_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
    invite_token_hash TEXT UNIQUE,
    invite_expires_at TEXT,
    invited_at TEXT NOT NULL,
    accepted_at TEXT,
    suspended_at TEXT
  );`,

  `CREATE INDEX IF NOT EXISTS idx_team_seats_account_user_id ON team_seats(account_user_id);`,
  `CREATE INDEX IF NOT EXISTS idx_team_seats_invite_token_hash ON team_seats(invite_token_hash);`,

  `CREATE TABLE IF NOT EXISTS seat_audit_logs (
    id TEXT PRIMARY KEY,
    account_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    actor_seat_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    event_type TEXT NOT NULL,
    platform TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('connected', 'disconnected')),
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_seat_audit_logs_account_user_id ON seat_audit_logs(account_user_id);`,

  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seat_id TEXT REFERENCES team_seats(id) ON DELETE CASCADE,
    active_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
    pending_source_url TEXT,
    pending_source_meta_json TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);`,

  `CREATE TABLE IF NOT EXISTS trial_guards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email_normalized TEXT NOT NULL,
    device_id_hash TEXT,
    ip_hash TEXT,
    attempt_used_at TEXT,
    trial_expires_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_trial_guards_email ON trial_guards(email_normalized);`,
  `CREATE INDEX IF NOT EXISTS idx_trial_guards_device ON trial_guards(device_id_hash);`,
  `CREATE INDEX IF NOT EXISTS idx_trial_guards_ip ON trial_guards(ip_hash);`,

  `CREATE TABLE IF NOT EXISTS workspace_presets (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_workspace_presets_workspace_id ON workspace_presets(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS social_connections (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram')),
    account_label TEXT NOT NULL,
    handle TEXT NOT NULL,
    oauth_token_ref TEXT NOT NULL,
    connected_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_social_connections_workspace_id ON social_connections(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
    retention_expires_at TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_sources_workspace_id ON sources(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS cached_transcripts (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    covered_start_sec INTEGER NOT NULL,
    covered_end_sec INTEGER NOT NULL,
    cues_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_cached_transcripts_source_id ON cached_transcripts(source_id);`,

  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    is_trial INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'configuring',
    config_json TEXT,
    expires_at TEXT,
    source_retention_expires_at TEXT,
    clip_retention_expires_at TEXT,
    user_altered_run INTEGER NOT NULL DEFAULT 0,
    run_evaluated INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_projects_workspace_id ON projects(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS analysis_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    config_json TEXT NOT NULL,
    timeframe_start_sec INTEGER NOT NULL,
    timeframe_end_sec INTEGER NOT NULL,
    reused_minutes INTEGER NOT NULL DEFAULT 0,
    billed_minutes INTEGER NOT NULL DEFAULT 0,
    reserved_minutes INTEGER NOT NULL DEFAULT 0,
    settled_minutes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    friendly_stage TEXT NOT NULL DEFAULT 'Queued',
    technical_detail TEXT,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    queue_tier TEXT NOT NULL DEFAULT 'free',
    queue_position INTEGER NOT NULL DEFAULT 1,
    eta_seconds INTEGER NOT NULL DEFAULT 0,
    is_congested INTEGER NOT NULL DEFAULT 0,
    failure_reason TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_project_id ON analysis_jobs(project_id);`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_jobs_user_id ON analysis_jobs(user_id);`,

  `CREATE TABLE IF NOT EXISTS candidate_moments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES analysis_jobs(id) ON DELETE CASCADE,
    rank_order INTEGER NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    suggested_start_sec REAL,
    suggested_end_sec REAL,
    auto_fixed INTEGER NOT NULL DEFAULT 0,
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
    is_weaker_candidate INTEGER NOT NULL DEFAULT 0,
    selected INTEGER NOT NULL DEFAULT 1,
    transcript_excerpt TEXT NOT NULL DEFAULT ''
  );`,

  `CREATE INDEX IF NOT EXISTS idx_candidate_moments_job_id ON candidate_moments(job_id);`,

  `CREATE TABLE IF NOT EXISTS clips (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    moment_id TEXT REFERENCES candidate_moments(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    caption_cues_json TEXT NOT NULL DEFAULT '[]',
    crop_offset_x REAL NOT NULL DEFAULT 0,
    appearance_json TEXT NOT NULL DEFAULT '{}',
    resolution TEXT NOT NULL DEFAULT '720p',
    watermarked INTEGER NOT NULL DEFAULT 1,
    render_status TEXT NOT NULL DEFAULT 'queued',
    auto_retry_count INTEGER NOT NULL DEFAULT 0,
    render_error TEXT,
    approval_status TEXT NOT NULL DEFAULT 'ready',
    media_url TEXT,
    media_bytes BLOB,
    vtt_content TEXT,
    retention_expires_at TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_clips_project_id ON clips(project_id);`,
  `CREATE INDEX IF NOT EXISTS idx_clips_workspace_id ON clips(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS publish_jobs (
    id TEXT PRIMARY KEY,
    clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram')),
    destination_label TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    hashtags_json TEXT NOT NULL DEFAULT '[]',
    scheduled_for TEXT,
    recommended_time TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    external_post_id TEXT,
    published_at TEXT,
    error_message TEXT
  );`,

  `CREATE INDEX IF NOT EXISTS idx_publish_jobs_workspace_id ON publish_jobs(workspace_id);`,

  `CREATE TABLE IF NOT EXISTS minute_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id TEXT,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('monthly_grant', 'monthly_expire', 'topup_grant', 'topup_expire', 'reserve', 'settle', 'refund')),
    bucket TEXT NOT NULL CHECK (bucket IN ('monthly', 'topup')),
    minutes_delta INTEGER NOT NULL,
    expires_at TEXT,
    note TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_minute_ledger_user_id ON minute_ledger(user_id);`,

  `CREATE TABLE IF NOT EXISTS topup_packs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_code TEXT NOT NULL,
    total_minutes INTEGER NOT NULL,
    remaining_minutes INTEGER NOT NULL,
    price_cents INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_topup_packs_user_id ON topup_packs(user_id);`,

  `CREATE TABLE IF NOT EXISTS analytics_events (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    workspace_id TEXT,
    project_id TEXT,
    event_name TEXT NOT NULL,
    properties_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_analytics_events_name ON analytics_events(event_name);`,
  `CREATE INDEX IF NOT EXISTS idx_analytics_events_user_id ON analytics_events(user_id);`
];

export function applySchema(db: DatabaseSync): void {
  for (const sql of SCHEMA_STATEMENTS) {
    db.exec(sql);
  }
  const projectCols = db
    .prepare(`PRAGMA table_info(projects)`)
    .all() as Array<{ name: string }>;
  if (!projectCols.some((col) => col.name === "config_json")) {
    db.exec(`ALTER TABLE projects ADD COLUMN config_json TEXT`);
  }
  if (!projectCols.some((col) => col.name === "user_altered_run")) {
    db.exec(`ALTER TABLE projects ADD COLUMN user_altered_run INTEGER NOT NULL DEFAULT 0`);
  }
  if (!projectCols.some((col) => col.name === "run_evaluated")) {
    db.exec(`ALTER TABLE projects ADD COLUMN run_evaluated INTEGER NOT NULL DEFAULT 0`);
  }

  const clipCols = db
    .prepare(`PRAGMA table_info(clips)`)
    .all() as Array<{ name: string }>;
  if (!clipCols.some((col) => col.name === "media_bytes")) {
    db.exec(`ALTER TABLE clips ADD COLUMN media_bytes BLOB`);
  }
  if (!clipCols.some((col) => col.name === "vtt_content")) {
    db.exec(`ALTER TABLE clips ADD COLUMN vtt_content TEXT`);
  }

  const userCols = db
    .prepare(`PRAGMA table_info(users)`)
    .all() as Array<{ name: string }>;
  if (!userCols.some((col) => col.name === "team_seats_json")) {
    db.exec(`ALTER TABLE users ADD COLUMN team_seats_json TEXT`);
  }

  const sessionCols = db
    .prepare(`PRAGMA table_info(sessions)`)
    .all() as Array<{ name: string }>;
  if (!sessionCols.some((col) => col.name === "seat_id")) {
    db.exec(`ALTER TABLE sessions ADD COLUMN seat_id TEXT REFERENCES team_seats(id) ON DELETE CASCADE`);
  }

  const jobCols = db
    .prepare(`PRAGMA table_info(analysis_jobs)`)
    .all() as Array<{ name: string }>;
  if (!jobCols.some((col) => col.name === "billing_meta_json")) {
    db.exec(`ALTER TABLE analysis_jobs ADD COLUMN billing_meta_json TEXT`);
  }

  migrateLegacyTeamSeats(db);
}

export function migrateLegacyTeamSeatsForUser(
  db: DatabaseSync,
  userId: string,
  teamSeatsJson: string | null | undefined
): void {
  if (!teamSeatsJson) {
    return;
  }

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO team_seats (
      id, account_user_id, email, name, password_hash, status, invite_token_hash, invite_expires_at, invited_at
    ) VALUES (?, ?, ?, ?, NULL, 'invited', NULL, NULL, ?)`
  );

  try {
    const parsed = JSON.parse(teamSeatsJson);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (
          item &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          typeof item.email === "string" &&
          typeof item.name === "string" &&
          typeof item.addedAt === "string"
        ) {
          insertStmt.run(
            item.id,
            userId,
            item.email.trim().toLowerCase(),
            item.name,
            item.addedAt
          );
        }
      }
    }
    db.prepare(`UPDATE users SET team_seats_json = NULL WHERE id = ?`).run(userId);
  } catch {
    // Preserve malformed legacy data without blocking startup
  }
}

function migrateLegacyTeamSeats(db: DatabaseSync): void {
  const legacyUsers = db
    .prepare(
      `SELECT id, team_seats_json FROM users WHERE team_seats_json IS NOT NULL AND team_seats_json != ''`
    )
    .all() as Array<{ id: string; team_seats_json: string }>;

  for (const row of legacyUsers) {
    migrateLegacyTeamSeatsForUser(db, row.id, row.team_seats_json);
  }
}
