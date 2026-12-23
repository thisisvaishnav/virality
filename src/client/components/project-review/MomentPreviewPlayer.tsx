import { useEffect, useRef, useState } from "react";
import { getCameraRegion, type CameraRegion } from "../../../shared/framing.js";
import type { ProjectConfigDto, TranscriptCueDto } from "../../../shared/types.js";
import { formatDuration } from "../../lib/format.js";
import { SkeuoButton, Typography } from "../ui/index.js";
import { previewCameraPanes, previewDimensions, previewRect } from "./moment-preview-geometry.js";
import "./moment-preview-player.css";

const backgrounds = import.meta.glob<string>("../../assets/backgrounds/*.mp4", { eager: true, import: "default", query: "?url" });

export interface PreviewReferenceFrame { url: string; timeSec: number; width: number; height: number }
export type MomentPreviewConfig = Pick<ProjectConfigDto, "aspectRatio" | "framingTemplate" | "splitScreenEnabled" |
  "splitScreenPreset" | "splitRatio" | "bannerEnabled" | "captionEnabled">;

export function MomentPreviewPlayer({ url, config, cues, startSec, draftStart, draftEnd, summary, onError, onReferenceFrame }: {
  url: string; config: MomentPreviewConfig; cues: readonly TranscriptCueDto[]; startSec: number;
  draftStart: number; draftEnd: number; summary: string; onError: () => void;
  onReferenceFrame?: (frame: PreviewReferenceFrame) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const background = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [sourceView, setSourceView] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [referenceReady, setReferenceReady] = useState(false);
  const [width, height] = previewDimensions(config.aspectRatio);
  const backgroundUrl = config.framingTemplate?.layout !== "stacked" && config.splitScreenEnabled && config.splitScreenPreset
    ? backgrounds[`../../assets/backgrounds/${config.splitScreenPreset}.mp4`] : undefined;
  const low = Math.max(0, Math.min(duration, draftStart - startSec));
  const high = Math.max(low, Math.min(duration, draftEnd - startSec));
  const canTrim = duration > 0 && draftStart >= startSec && draftEnd <= startSec + duration + .35 && high > low;
  const from = canTrim ? low : 0, to = canTrim ? high : duration;

  function captureReference(media: HTMLVideoElement) {
    if (!onReferenceFrame || media.readyState < 2 || !media.videoWidth || !media.videoHeight) return;
    const still = document.createElement("canvas");
    const scale = Math.min(1, 960 / Math.max(media.videoWidth, media.videoHeight));
    still.width = Math.round(media.videoWidth * scale); still.height = Math.round(media.videoHeight * scale);
    const context = still.getContext("2d"); if (!context) return;
    try {
      context.drawImage(media, 0, 0, still.width, still.height);
      onReferenceFrame({ url: still.toDataURL("image/jpeg", .85), timeSec: startSec + media.currentTime, width: still.width, height: still.height });
    } catch { /* A frame is only available for readable local media. */ }
  }

  useEffect(() => {
    const media = video.current, stage = canvas.current, backdrop = background.current;
    if (!media || !stage) return;
    const ctx = stage.getContext("2d", { alpha: false });
    if (!ctx) return;
    const draw = () => {
      if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) return;
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, width, height);
      const pane = (clip: HTMLVideoElement, y: number, h: number, crop?: CameraRegion, contain = false) => {
        if (!clip.videoWidth || !clip.videoHeight || clip.readyState < 2) return;
        const r = previewRect(clip.videoWidth, clip.videoHeight, width, h, crop, contain);
        ctx.drawImage(clip, r.sx, r.sy, r.sw, r.sh, r.dx, y + r.dy, r.dw, r.dh);
      };
      const framing = config.framingTemplate;
      const camera1 = framing && getCameraRegion(framing, "cam1");
      if (sourceView) pane(media, 0, height, undefined, true);
      else if (backgroundUrl) {
        const top = Math.round(height * (config.splitRatio === "70:30" ? .7 : config.splitRatio === "60:40" ? .6 : .5));
        pane(media, 0, top, camera1);
        if (background.current) pane(background.current, top, height - top);
      } else {
        const panes = previewCameraPanes(height, framing);
        panes.forEach(({ y, height: paneHeight, region }) => pane(media, y, paneHeight, region));
        if (panes.length === 2 && config.bannerEnabled) {
          const top = panes[1]!.y;
          ctx.fillStyle = "#000"; ctx.fillRect(0, top - 19, width, 38);
          ctx.fillStyle = "#fff"; ctx.font = "bold 19px sans-serif"; ctx.textAlign = "center";
          ctx.fillText(summary.slice(0, 120), width / 2, top + 7, width - 24);
        }
      }
      if (!sourceView && config.captionEnabled !== false) {
        const sourceTime = startSec + media.currentTime;
        const cue = cues.find(c => c.startSec <= sourceTime && c.endSec > sourceTime);
        if (cue) {
          ctx.font = `bold ${Math.round(width * .045)}px sans-serif`; ctx.textAlign = "center";
          const lines: string[] = []; let line = "";
          for (const word of cue.text.split(/\s+/u)) {
            const next = line ? `${line} ${word}` : word;
            if (line && ctx.measureText(next).width > width * .85) { lines.push(line); line = word; }
            else line = next;
          }
          if (line) lines.push(line);
          const visible = lines.slice(0, 3), lineHeight = Math.round(width * .06);
          ctx.strokeStyle = "#000"; ctx.lineWidth = 4; ctx.fillStyle = "#fff";
          visible.forEach((text, index) => {
            const y = height * .78 + index * lineHeight;
            ctx.strokeText(text, width / 2, y, width * .9); ctx.fillText(text, width / 2, y, width * .9);
          });
        }
      }
      // The original delivered source is already watermarked; keep the label visible after cropping.
      ctx.font = "bold 15px sans-serif"; ctx.textAlign = "left";
      ctx.fillStyle = "rgba(0,0,0,.7)"; ctx.fillRect(8, height - 30, 133, 22);
      ctx.fillStyle = "#fff"; ctx.fillText("Virality Preview", 14, height - 14);
    };
    let frame = 0;
    let lastDraw = -Infinity;
    const usesVideoFrames = typeof media.requestVideoFrameCallback === "function";
    const cancel = () => {
      if (usesVideoFrames) media.cancelVideoFrameCallback(frame);
      else cancelAnimationFrame(frame);
    };
    const schedule = () => {
      if (!media.paused && !media.ended) frame = usesVideoFrames
        ? media.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
    };
    function loop(now: number) {
      if (usesVideoFrames || now - lastDraw >= 1000 / 30 - 1) { draw(); lastDraw = now; }
      schedule();
    }
    const play = () => { cancel(); lastDraw = -Infinity; schedule(); };
    const pause = () => { cancel(); draw(); };
    media.addEventListener("play", play); media.addEventListener("pause", pause);
    media.addEventListener("loadeddata", draw); media.addEventListener("seeked", draw);
    backdrop?.addEventListener("loadeddata", draw);
    if (backdrop && !media.paused) void backdrop.play().catch(() => {});
    draw(); if (!media.paused) play();
    return () => { cancel(); media.removeEventListener("play", play); media.removeEventListener("pause", pause);
      media.removeEventListener("loadeddata", draw); media.removeEventListener("seeked", draw);
      backdrop?.removeEventListener("loadeddata", draw); };
  }, [url, config, cues, startSec, summary, sourceView, width, height, backgroundUrl]);

  useEffect(() => {
    const media = video.current;
    if (media && duration && (media.currentTime < from || media.currentTime >= to)) media.currentTime = from;
  }, [from, to, duration]);

  return <div className="sv-stack-xs sv-w-full">
    <div className="sv-moment-preview-stage">
      <video ref={video} className="sv-moment-preview-source" data-testid="moment-preview-video" src={url}
        autoPlay playsInline preload="auto" aria-hidden="true" onError={onError}
        onLoadedMetadata={event => setDuration(event.currentTarget.duration)}
        onLoadedData={event => { setReferenceReady(true); captureReference(event.currentTarget); }}
        onPlay={() => { setPlaying(true); if (background.current) void background.current.play().catch(() => {}); }}
        onPause={() => { setPlaying(false); background.current?.pause(); }}
        onTimeUpdate={event => {
          const media = event.currentTarget;
          if (to > 0 && media.currentTime >= to && !media.paused) { media.pause(); media.currentTime = to; }
          setTime(media.currentTime);
        }} />
      {backgroundUrl && <video ref={background} className="sv-moment-preview-source" src={backgroundUrl} muted loop playsInline preload="auto" aria-hidden="true" />}
      <canvas ref={canvas} className="sv-moment-preview-video" data-testid="moment-preview-canvas" width={width} height={height}
        aria-label={sourceView ? "Source video preview" : "Framed video preview"} />
    </div>
    <div className="sv-row-between sv-row-wrap sv-gap-sm">
      <SkeuoButton size="sm" variant="tab" onClick={() => {
        const media = video.current; if (!media) return;
        if (!media.paused) media.pause(); else { if (media.currentTime >= to) media.currentTime = from; void media.play().catch(() => {}); }
      }}>{playing ? "Pause" : "Play"}</SkeuoButton>
      <Typography variant="label-sm" tone="muted" tabularNums>{formatDuration(startSec + time)}</Typography>
      <SkeuoButton size="sm" variant="tab" onClick={() => setSourceView(value => !value)}>{sourceView ? "Show framing" : "Show source"}</SkeuoButton>
      {onReferenceFrame && <SkeuoButton size="sm" variant="tab" disabled={!referenceReady} onClick={() => {
        const media = video.current; if (!media) return; media.pause(); captureReference(media); setSourceView(false);
      }}>Frame this moment</SkeuoButton>}
    </div>
    <input type="range" aria-label="Seek preview" min={from} max={to || 1} step="0.05" value={Math.min(to || 1, Math.max(from, time))}
      disabled={!duration} onChange={event => { if (video.current) video.current.currentTime = Number(event.target.value); }} />
    <Typography variant="label-sm" tone="muted">{width} × {height} interactive preview · Final export may differ.</Typography>
  </div>;
}
