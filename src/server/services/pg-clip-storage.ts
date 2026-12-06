import type { ClipMediaStoragePort } from "../adapters/ports.js";
import { isUuid, requirePg, type PgQueryable, type PgSql } from "../db/pg-client.js";

/**
 * Stores rendered MP4 bytes in `clips.media_bytes` (`BYTEA`) inside Postgres behind
 * `ClipMediaStoragePort` so future external object storage adapters remain plug-compatible.
 */
export class PgClipMediaStorageAdapter implements ClipMediaStoragePort {
  private readonly pg: PgSql | null;

  constructor(pg: PgSql | null) {
    this.pg = pg;
  }

  private resolveQueryable(queryable?: unknown): PgQueryable {
    if (queryable) {
      return queryable as PgQueryable;
    }
    return requirePg(this.pg);
  }

  async putRenderedMedia(
    clipId: string,
    bytes: Uint8Array,
    queryable?: unknown
  ): Promise<void> {
    if (!isUuid(clipId)) {
      return;
    }
    const q = this.resolveQueryable(queryable);
    await q`
      UPDATE clips
      SET media_bytes = ${Buffer.from(bytes)}
      WHERE id = ${clipId}
    `;
  }

  async getRenderedMedia(clipId: string): Promise<Uint8Array | null> {
    if (!isUuid(clipId)) {
      return null;
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ media_bytes: Uint8Array | Buffer | null }>>`
      SELECT media_bytes
      FROM clips
      WHERE id = ${clipId} AND deleted_at IS NULL
      LIMIT 1
    `;
    const mediaBytes = rows[0]?.media_bytes;
    if (!mediaBytes) {
      return null;
    }
    return new Uint8Array(mediaBytes);
  }

  async deleteRenderedMedia(clipId: string, queryable?: unknown): Promise<void> {
    if (!isUuid(clipId)) {
      return;
    }
    const q = this.resolveQueryable(queryable);
    await q`
      UPDATE clips
      SET media_bytes = NULL
      WHERE id = ${clipId}
    `;
  }
}
