import type { PgQueryable } from "./pg-client.js";

/** Clip rows for rendering and the UI, excluding MP4 bytes and caption files. */
export function clipMetadataColumns(sql: PgQueryable) {
  return sql`c.id, c.project_id, c.workspace_id, c.moment_id, c.title,
    c.start_sec, c.end_sec, c.caption_cues, c.crop_offset_x, c.appearance,
    c.framing_override, c.banner_text, c.framing_warnings, c.framing_snapshot,
    c.framing_revision, c.needs_rerender,
    c.resolution, c.watermarked, c.render_status, c.auto_retry_count, c.render_error,
    c.approval_status, c.media_url, c.retention_expires_at, c.created_at`;
}
