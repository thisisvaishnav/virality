import { isUuid, type PgSql } from "../db/pg-client.js";
import type { FileSourceMediaStorage } from "./node-source-media.js";
import type { AuthorizedYouTubeSource, YouTubeSourcePermission } from "./ports.js";

export type PrivateMediaLookup = {
  sourceId: string;
  accountId?: string;
  workspaceId?: string;
};

interface SourceRow {
  kind: "upload" | "youtube";
  file_path: string | null;
  youtube_video_id: string | null;
  duration_sec: number;
}

async function findActiveSource(pg: PgSql, input: PrivateMediaLookup, now: Date): Promise<SourceRow | undefined> {
  if (!input.accountId || !input.workspaceId ||
      ![input.sourceId, input.accountId, input.workspaceId].every(isUuid)) return undefined;
  const [row] = await pg<SourceRow[]>`
    SELECT kind, file_path, youtube_video_id, duration_sec FROM sources
    WHERE id = ${input.sourceId} AND account_id = ${input.accountId}
      AND workspace_id = ${input.workspaceId} AND deleted_at IS NULL AND status = 'ready'
      AND (retention_expires_at IS NULL OR retention_expires_at > ${now.toISOString()}::timestamptz)
  `;
  return row;
}

async function asAuthorizedYouTube(
  row: SourceRow | undefined, permission: YouTubeSourcePermission
): Promise<AuthorizedYouTubeSource | null> {
  if (row?.kind !== "youtube" || !row.youtube_video_id ||
      !/^[a-zA-Z0-9_-]{11}$/u.test(row.youtube_video_id) ||
      !Number.isSafeInteger(row.duration_sec) || row.duration_sec <= 0 ||
      !(await permission.isVideoPermitted(row.youtube_video_id))) return null;
  return { kind: "youtube", videoId: row.youtube_video_id, durationSec: row.duration_sec };
}

/** Returns identity only. Does not contact the provider or require a local file. */
export function makeAuthorizedYouTubeSourceLookup(
  pg: PgSql, permission: YouTubeSourcePermission, now: () => Date = () => new Date(),
  allowsAccount?: (accountId?: string) => Promise<boolean>
) {
  return async (input: PrivateMediaLookup): Promise<AuthorizedYouTubeSource | null> =>
    !allowsAccount || await allowsAccount(input.accountId)
      ? asAuthorizedYouTube(await findActiveSource(pg, input, now()), permission) : null;
}

/** Use only from authenticated app jobs; never accept paths or keys from clients. */
export function makeNodeSourceResolver(
  pg: PgSql,
  storage: FileSourceMediaStorage,
  now: () => Date = () => new Date(),
  youtubePermission?: YouTubeSourcePermission
) {
  return async (input: PrivateMediaLookup) => {
    if (!input.accountId || !input.workspaceId) throw new Error("Source ownership is unavailable.");
    const row = await findActiveSource(pg, input, now());
    if (!row?.file_path?.startsWith("media:") ||
        (row.kind === "youtube" && (!youtubePermission || !(await asAuthorizedYouTube(row, youtubePermission))))) {
      throw new Error("The source video is no longer available.");
    }
    if (!(await storage.exists(row.file_path))) throw new Error("The source video file is missing.");
    const inputFormat = await storage.inputFormatFor(row.file_path);
    if (!inputFormat) throw new Error("The source media container is unsupported.");
    return { path: storage.pathFor(row.file_path), durationSec: row.duration_sec, inputFormat };
  };
}
