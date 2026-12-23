import { useEffect, useRef, useState } from "react";
import { api, ApiClientError } from "../../lib/api.js";
import type { ProjectConfigDto, TranscriptCueDto } from "../../../shared/types.js";
import { MomentPreviewCache } from "../../lib/moment-preview-cache.js";
import { MomentPreviewPlayer } from "./MomentPreviewPlayer.js";
import { YouTubeSourcePlayer } from "./YouTubeSourcePlayer.js";
import { Banner, Icon, SkeuoButton, Typography } from "../ui/index.js";

export function MomentVideoPreview({ projectId, momentId, startSec, endSec, partial, cache, config, cues, draftStart, draftEnd, summary, youtubeVideoId }: {
  projectId: string;
  momentId: string;
  partial: boolean;
  startSec: number; endSec: number;
  cache: MomentPreviewCache;
  config: ProjectConfigDto; cues: readonly TranscriptCueDto[];
  draftStart: number; draftEnd: number; summary: string;
  youtubeVideoId?: string;
}) {
  const [url, setUrl] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry: boolean }>();
  const cacheKey = `${projectId}:${momentId}:${startSec}:${endSec}`;
  const request = useRef<AbortController>(undefined);
  const objectUrl = useRef<string>(undefined);
  useEffect(() => () => {
    request.current?.abort();
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
  }, []);

  const start = async () => {
    if (loading || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setFailure(undefined);
    setLoading(true);
    try {
      const cached = cache.get(cacheKey);
      if (!cached && youtubeVideoId) setShowSource(true);
      const blob = cached ?? await api.previewMoment(projectId, momentId, controller.signal);
      if (controller.signal.aborted) return;
      if (!cached) cache.put(cacheKey, blob);
      objectUrl.current = URL.createObjectURL(blob);
      setUrl(objectUrl.current);
      setShowSource(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(error instanceof ApiClientError
        ? { message: error.message, retry: error.status >= 500 }
        : { message: "Preview didn’t load. Try again.", retry: true });
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <div className="sv-stack-xs sv-w-full">
      <Typography variant="label-sm" tone="muted">
        {partial ? "First 60 seconds · interactive preview" : "Interactive preview · no export or processing minutes"}
      </Typography>
      {!url && youtubeVideoId && (showSource ? <>
        <Typography variant="label-sm" tone="muted">Original YouTube playback{loading ? " · preparing framed preview" : ""}</Typography>
        <YouTubeSourcePlayer videoId={youtubeVideoId} startSec={startSec} endSec={endSec} />
        <SkeuoButton variant="tab" size="sm" onClick={() => setShowSource(false)}>Hide source</SkeuoButton>
      </> : <SkeuoButton variant="tab" size="sm" onClick={() => setShowSource(true)}>Play original now</SkeuoButton>)}
      {url ? (
        <MomentPreviewPlayer url={url} config={config} cues={cues} startSec={startSec} draftStart={draftStart}
          draftEnd={draftEnd} summary={summary} onError={() => {
            cache.delete(cacheKey);
            URL.revokeObjectURL(url);
            objectUrl.current = undefined;
            setUrl(undefined);
            setFailure({ message: "This preview couldn’t play. Try again or upload the original.", retry: true });
          }} />
      ) : !failure || failure.retry ? (
        <SkeuoButton variant="tab" size="sm" disabled={loading} onClick={() => void start()}>
          <Icon name="play_arrow" size={15} />
          <span>{loading ? "Loading preview…" : failure ? "Retry preview" : "Preview moment"}</span>
        </SkeuoButton>
      ) : null}
      {failure ? (
        <Banner tone="danger" role="status">
          {failure.message} <SkeuoButton to="/dashboard/configure" variant="tab" size="sm">Upload original</SkeuoButton>
        </Banner>
      ) : null}
    </div>
  );
}
