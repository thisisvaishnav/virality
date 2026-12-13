import type { PgSql } from "../db/pg-client.js";
import type { FileSourceMediaStorage } from "./node-source-media.js";

export type PrivateMediaLookup = {
  sourceId: string;
  accountId?: string;
  workspaceId?: string;
};

/** Use only from authenticated app jobs; never accept paths or keys from clients. */
export function makeNodeSourceResolver(
  pg: PgSql,
  storage: FileSourceMediaStorage,
  now: () => Date = () => new Date()
) {
  return async (input: PrivateMediaLookup) => {
    if (!input.accountId || !input.workspaceId) throw new Error("Source ownership is unavailable.");
    const [row] = await pg<Array<{ file_path: string; duration_sec: number }>>`
      SELECT file_path, duration_sec FROM sources
      WHERE id = ${input.sourceId} AND account_id = ${input.accountId}
        AND workspace_id = ${input.workspaceId} AND deleted_at IS NULL
        AND kind = 'upload' AND status = 'ready' AND file_path LIKE 'media:%'
        AND (retention_expires_at IS NULL OR retention_expires_at > ${now().toISOString()}::timestamptz)
    `;
    if (!row) throw new Error("The source video is no longer available.");
    if (!(await storage.exists(row.file_path))) throw new Error("The source video file is missing.");
    const inputFormat = await storage.inputFormatFor(row.file_path);
    if (!inputFormat) throw new Error("The source media container is unsupported.");
    return { path: storage.pathFor(row.file_path), durationSec: row.duration_sec, inputFormat };
  };
}
