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
  const resolveSource = makeNodeSourceResolver(pg, storage, () => options.clock?.now() ?? new Date());
  const overrides: Pick<AppOverrides, "mediaUpload" | "youtubeMetadata" | "transcriptionScoring" | "render"> = {
    mediaUpload,
    youtubeMetadata: new NodeYouTubeMetadataAdapter({ ...options.youtube, mediaUpload }),
    transcriptionScoring: new NodeMediaAnalysisAdapter({ resolveSource, speechToText: options.speechToText }),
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
  // Fresh uploads can be written before their source transaction commits.
  const candidates = (await storage.listOlderThan(new Date(now.getTime() - 30 * 60_000))).slice(0, 250);
  if (candidates.length === 0) return;
  const rows = await pg<Array<{ file_path: string }>>`
    SELECT file_path FROM sources WHERE file_path = ANY(${candidates}::text[])
  `;
  const referenced = new Set(rows.map((row) => row.file_path));
  for (const key of candidates) if (!referenced.has(key)) await storage.remove(key);
}
