import type { AppInstance, AppOverrides } from "../app.js";
import type { PgSql } from "../db/pg-client.js";
import type { Clock } from "./ports.js";
import {
  FileSourceMediaStorage, NodeMediaUploadAdapter, NodeYouTubeMetadataAdapter,
  type NodeYouTubeMetadataOptions
} from "./node-source-media.js";
import { makeNodeSourceResolver } from "./node-source-resolver.js";
import { NodeMediaAnalysisAdapter, type SpeechToTextPort } from "./node-media-analysis.js";
import { NodeClipRenderAdapter } from "./node-clip-render.js";

interface NodeMediaOptions {
  rootDir: string;
  clock?: Clock;
  youtube?: Omit<NodeYouTubeMetadataOptions, "mediaUpload">;
  speechToText?: SpeechToTextPort;
}

export function makeNodeMediaAdapters(pg: PgSql, options: NodeMediaOptions) {
  const storage = new FileSourceMediaStorage(options.rootDir);
  const mediaUpload = new NodeMediaUploadAdapter(storage);
  const youtubeMetadata = new NodeYouTubeMetadataAdapter({ ...options.youtube, mediaUpload });
  const resolveSource = makeNodeSourceResolver(pg, storage, () => options.clock?.now() ?? new Date());
  const overrides: Pick<AppOverrides, "mediaUpload" | "youtubeMetadata" | "transcriptionScoring" | "render"> = {
    mediaUpload,
    youtubeMetadata,
    transcriptionScoring: new NodeMediaAnalysisAdapter({
      resolveSource,
      speechToText: {
        async transcribe(input) {
          if (input.youtubeVideoId) {
            const cues = await youtubeMetadata.captions(input.youtubeVideoId, input.language);
            if (cues.length) return cues;
          }
          return options.speechToText?.transcribe(input) ?? [];
        }
      }
    }),
    render: new NodeClipRenderAdapter({ resolveSource })
  };
  return { overrides, storage };
}

/** Eventual cleanup for expired objects, deleted Workspaces and failed ingests. */
export async function reconcileNodeSourceStorage(
  instance: AppInstance,
  pg: PgSql,
  storage: FileSourceMediaStorage,
  now: Date
): Promise<void> {
  await instance.services.trial.syncExpiry();
  await instance.services.source.purgeInactiveMedia();
  // Do not leave a real MP4 or its captions behind after its download deadline.
  await pg`
    WITH expired AS (
      SELECT id FROM clips WHERE retention_expires_at <= ${now.toISOString()}::timestamptz
        AND (media_bytes IS NOT NULL OR vtt_content IS NOT NULL)
      ORDER BY retention_expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE clips
    SET media_bytes = NULL, media_url = NULL, vtt_content = NULL, caption_cues = '[]'::jsonb,
        render_status = 'failed', render_error = 'Clip media expired.'
    WHERE id IN (SELECT id FROM expired)
  `;
  // Fresh uploads can be written before their source transaction commits.
  const candidates = await storage.listOlderThan(new Date(now.getTime() - 30 * 60_000));
  for (let offset = 0; offset < candidates.length; offset += 250) {
    const batch = candidates.slice(offset, offset + 250);
    const rows = await pg<Array<{ file_path: string }>>`
      SELECT file_path FROM sources WHERE file_path = ANY(${batch}::text[])
    `;
    const referenced = new Set(rows.map((row) => row.file_path));
    for (const key of batch) if (!referenced.has(key)) await storage.remove(key);
  }
}
