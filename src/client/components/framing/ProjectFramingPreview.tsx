import { useEffect, useRef, useState, type ReactNode } from "react";
import { framingPreviewWindow, FRAMING_PREVIEW_SECONDS } from "../../../shared/framing-preview.js";
import type { SourceDto } from "../../../shared/types.js";
import { api } from "../../lib/api.js";
import { MomentPreviewCache } from "../../lib/moment-preview-cache.js";
import { MomentPreviewPlayer, type MomentPreviewConfig, type PreviewReferenceFrame } from "../project-review/MomentPreviewPlayer.js";
import { YouTubeSourcePlayer } from "../project-review/YouTubeSourcePlayer.js";
import { Banner, Field, Input, SkeuoButton, Typography } from "../ui/index.js";

export function ProjectFramingPreview({ projectId, source, config, initialStartSec, onReferenceFrame, children }: {
  projectId: string; source: SourceDto; config: MomentPreviewConfig; initialStartSec: number;
  onReferenceFrame: (frame: PreviewReferenceFrame) => void; children: ReactNode;
}) {
  const [start, setStart] = useState<string>(String(Math.max(0, Math.min(source.durationSec - 1, Math.floor(initialStartSec)))));
  const [current, setCurrent] = useState<{ url: string; startSec: number; endSec: number }>();
  const [original, setOriginal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [cache] = useState(() => new MomentPreviewCache());
  const request = useRef<AbortController>(undefined);
  const objectUrl = useRef<string>(undefined);
  const window = start.trim() ? framingPreviewWindow(source.durationSec, Number(start)) : null;

  useEffect(() => {
    const timer = globalThis.setInterval(() => cache.sweep(), 15_000);
    return () => { globalThis.clearInterval(timer); cache.clear(); request.current?.abort();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); };
  }, [cache]);

  async function load() {
    if (!window || request.current) return;
    if (current?.startSec === window.startSec) { setOriginal(false); return; }
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(undefined);
    const key = `${projectId}:${source.id}:${window.startSec}:${window.endSec}`;
    try {
      const cached = cache.get(key);
      const blob = cached ?? await api.previewProjectFraming(projectId, window.startSec, controller.signal);
      if (controller.signal.aborted) return;
      if (!cached) cache.put(key, blob);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      const url = URL.createObjectURL(blob); objectUrl.current = url;
      setCurrent({ ...window, url }); setOriginal(false);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Preview could not load. Try again or upload the original.");
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <div className="sv-stack-sm" data-testid="configure-video-preview">
    {original && source.youtubeVideoId && window ? <YouTubeSourcePlayer videoId={source.youtubeVideoId} {...window} />
      : current ? <MomentPreviewPlayer key={current.url} url={current.url} config={config} cues={[]} startSec={current.startSec}
        draftStart={current.startSec} draftEnd={current.endSec} summary={source.title} onReferenceFrame={onReferenceFrame}
        onError={() => { cache.delete(`${projectId}:${source.id}:${current.startSec}:${current.endSec}`);
          URL.revokeObjectURL(current.url); objectUrl.current = undefined; setCurrent(undefined);
          setError("This preview could not play. Try again or upload the original."); }} /> : children}
    <Field htmlFor="framing-preview-start" label="Preview start (sec)">
      <Input id="framing-preview-start" type="number" min={0} max={source.durationSec - 1} step={1} value={start}
        disabled={loading} onChange={event => { setStart(event.target.value); setOriginal(false); }} />
    </Field>
    <div className="sv-row-between sv-row-wrap sv-gap-sm">
      <SkeuoButton type="button" size="sm" variant="lime" disabled={!window || loading} data-testid="configure-play-framed-preview"
        onClick={() => void load()}>{loading ? "Preparing preview…" : "Play framed preview"}</SkeuoButton>
      {source.youtubeVideoId && <SkeuoButton type="button" size="sm" variant="tab" disabled={!window || loading}
        onClick={() => setOriginal(value => !value)}>{original ? "Show framing" : "Play original"}</SkeuoButton>}
    </div>
    <Typography variant="label-sm" tone="muted">{FRAMING_PREVIEW_SECONDS}-second browser preview. No export or processing minutes. Captions are generated during analysis.</Typography>
    {error && <Banner tone="danger" role="status">{error}</Banner>}
  </div>;
}
