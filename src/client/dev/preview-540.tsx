import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ProjectConfigDto, TranscriptCueDto } from "../../shared/types.js";
import { defaultEditableFramingTemplate, type FramingTemplateV1 } from "../../shared/framing.js";
import { MomentPreviewPlayer, type PreviewReferenceFrame } from "../components/project-review/MomentPreviewPlayer.js";
import { FramingSetupPanel } from "../components/framing/FramingSetupPanel.js";
import { YouTubeSourcePlayer } from "../components/project-review/YouTubeSourcePlayer.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import sampleVideo from "../assets/look-preview/podcast-studio.mp4?url";
import "../styles/skeuo-tokens.css";
import "../styles/skeuo-ui.css";
import "../pages/review-board.css";
import "./preview-540.css";

const sampleCues: TranscriptCueDto[] = [
  { startSec: 0, endSec: 2, text: "Preview the moment before you export." },
  { startSec: 2, endSec: 30, text: "540 × 960 — rendered in your browser." }
];
const noCues: TranscriptCueDto[] = [];
type InitialPreview = { title: string; mediaUrl: string; startSec: number; endSec: number; cues: TranscriptCueDto[] };
const data = document.getElementById("local-preview-data")?.textContent;
const initialPreview: InitialPreview | undefined = data ? JSON.parse(data) : undefined;
declare const __LOCAL_YOUTUBE_PREVIEW_SERVER__: boolean;
const localServer = typeof __LOCAL_YOUTUBE_PREVIEW_SERVER__ !== "undefined" && __LOCAL_YOUTUBE_PREVIEW_SERVER__;

type Selection = { url: string; videoId: string; startSec: number; endSec: number };

function LocalCameraEditor({ config, framing, sourceKey, referenceFrame, onChangeFraming, toggleSplit }: {
  config: ProjectConfigDto; framing: FramingTemplateV1; sourceKey: string; referenceFrame: PreviewReferenceFrame | null;
  onChangeFraming: (next: FramingTemplateV1) => void; toggleSplit: (enabled: boolean) => void;
}) {
  return <FramingSetupPanel key={sourceKey} source={null} localReference={{ sourceKey, frame: referenceFrame }}
    aspectRatio={config.aspectRatio} framingTemplate={framing} captionEnabled={config.captionEnabled ?? false}
    captionStyle={config.captionStyle} bannerEnabled={config.bannerEnabled ?? false}
    fontFamily={config.fontFamily} primaryColor={config.primaryColor} accentColor={config.accentColor}
    background={{ enabled: config.splitScreenEnabled, preset: config.splitScreenPreset ?? "kinetic_abstract",
      ratio: config.splitRatio, onChangeEnabled: toggleSplit, onChangePreset: () => {}, onChangeRatio: () => {} }}
    onChangeFraming={onChangeFraming} onChangeCaptionEnabled={() => {}} onChangeCaptionStyle={() => {}} onChangeBannerEnabled={() => {}} />;
}

function LocalYouTubeLab({ config, toggleCaptions, toggleSplit }: {
  config: ProjectConfigDto; toggleCaptions: (value: boolean) => void; toggleSplit: (value: boolean) => void;
}) {
  const [input, setInput] = useState("https://www.youtube.com/watch?v=8A-6NoJbsFg");
  const [start, setStart] = useState("120"), [end, setEnd] = useState("150");
  const [selected, setSelected] = useState<Selection>();
  const [mediaUrl, setMediaUrl] = useState<string>();
  const [framing, setFraming] = useState<FramingTemplateV1>(() => defaultEditableFramingTemplate());
  const [referenceFrame, setReferenceFrame] = useState<PreviewReferenceFrame | null>(null);
  const framedConfig = useMemo(() => ({ ...config, framingTemplate: framing, splitScreenEnabled: framing.layout !== "stacked" && config.splitScreenEnabled }), [config, framing]);
  const [view, setView] = useState<"source" | "framed">("source");
  const [cues, setCues] = useState<TranscriptCueDto[]>([]);
  const [busy, setBusy] = useState<"preview" | "transcript">();
  const [error, setError] = useState<string>();
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => () => { if (mediaUrl) URL.revokeObjectURL(mediaUrl); }, [mediaUrl]);

  const select = (): Selection | undefined => {
    const videoId = extractYouTubeVideoId(input.trim()), startSec = Number(start), endSec = Number(end);
    if (!videoId || !/^[A-Za-z0-9_-]{11}$/u.test(videoId) || !input.trim().startsWith("https://") ||
        !Number.isSafeInteger(startSec) || !Number.isSafeInteger(endSec) || startSec < 0 || endSec <= startSec || endSec - startSec > 60) {
      setError("Enter a YouTube URL and an excerpt of 1–60 seconds."); return undefined;
    }
    const value = { url: `https://www.youtube.com/watch?v=${videoId}`, videoId, startSec, endSec };
    if (selected?.url !== value.url || selected.startSec !== startSec || selected.endSec !== endSec) {
      setMediaUrl(undefined); setCues([]); setSelected(value); setReferenceFrame(null);
      setFraming(current => defaultEditableFramingTemplate(current.layout));
    }
    setError(undefined); setView("source"); return value;
  };
  const post = async (selection: Selection, operation: "preview" | "transcript") => {
    const controller = new AbortController(); request.current = controller; setBusy(operation); setError(undefined);
    try {
      const response = await fetch(`/api/dev/youtube-preview${operation === "transcript" ? "/transcript" : ""}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(selection), signal: controller.signal
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "Preview failed.");
      if (operation === "preview") {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        setMediaUrl(URL.createObjectURL(blob)); setCues([]); setView("framed");
      } else {
        const value = await response.json(); if (!controller.signal.aborted) setCues(value.cues);
      }
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Preview failed."); }
    finally { if (!controller.signal.aborted) { setBusy(undefined); request.current = undefined; } }
  };
  const prepare = () => {
    const selection = select(); if (!selection) return;
    if (mediaUrl && selected?.url === selection.url && selected.startSec === selection.startSec && selected.endSec === selection.endSec) {
      setView("framed"); return;
    }
    void post(selection, "preview");
  };

  return <main className="local-preview">
    <header className="local-preview-header"><div><h1>Virality preview</h1><p>540 × 960 · Browser rendering</p></div><span className="local-preview-status">Local test</span></header>
    <div className="local-preview-grid">
      <section className="local-preview-player" aria-label="Preview player">
        {selected && view === "framed" && mediaUrl ? <MomentPreviewPlayer key={mediaUrl} url={mediaUrl} config={framedConfig} cues={cues} startSec={selected.startSec}
          draftStart={selected.startSec} draftEnd={selected.endSec} summary="YouTube preview" onReferenceFrame={setReferenceFrame} onError={() => { setError("The extracted video could not play."); setView("source"); }} />
          : selected ? <><p>Original playback · no extraction required</p><YouTubeSourcePlayer videoId={selected.videoId} startSec={selected.startSec} endSec={selected.endSec} /></>
          : <p>Paste a YouTube URL to play the selected moment.</p>}
        {busy && <p role="status">{busy === "preview" ? "Preparing the 540 × 960 framing preview…" : "Transcribing the extracted clip…"}</p>}
        {error && <p role="alert" className="local-preview-error">{error}</p>}
      </section>
      <div className="local-preview-editor-column"><section className="local-preview-controls" aria-label="Preview settings">
        <h2>YouTube source</h2>
        <label className="local-preview-file">Video URL<input type="url" value={input} disabled={!!busy} onChange={event => setInput(event.target.value)} /></label>
        <div className="local-preview-range"><label>Start (sec)<input type="number" min="0" value={start} disabled={!!busy} onChange={event => setStart(event.target.value)} /></label>
          <label>End (sec)<input type="number" min="1" value={end} disabled={!!busy} onChange={event => setEnd(event.target.value)} /></label></div>
        <button type="button" disabled={!!busy} onClick={() => select()}>Play original</button>
        <button type="button" disabled={!!busy} onClick={prepare}>{busy === "preview" ? "Preparing…" : "Preview 540 × 960"}</button>
        {mediaUrl && selected && <button type="button" disabled={!!busy} onClick={() => void post(selected, "transcript")}>{cues.length ? "Refresh captions" : "Generate captions"}</button>}
        <h2>Framed preview settings</h2>
        <label><input type="checkbox" checked={config.captionEnabled ?? false} onChange={event => toggleCaptions(event.target.checked)} /> Captions</label>
        <label><input type="checkbox" checked={framedConfig.splitScreenEnabled} disabled={framing.layout === "stacked"} onChange={event => toggleSplit(event.target.checked)} /> Split-screen background</label>
        <p className="local-preview-note">YouTube's player displays the original immediately. The framed preview uses a bounded, cached video excerpt; captions are generated separately on request.</p>
      </section>
      {mediaUrl && selected && view === "framed" && <LocalCameraEditor config={framedConfig} framing={framing} referenceFrame={referenceFrame}
        sourceKey={`${selected.videoId}:${selected.startSec}:${selected.endSec}`} onChangeFraming={setFraming} toggleSplit={toggleSplit} />}
      </div>
    </div>
  </main>;
}

function PreviewSandbox() {
  const [file, setFile] = useState<File | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [captionEnabled, setCaptionEnabled] = useState(true);
  const [splitScreenEnabled, setSplitScreenEnabled] = useState(false);
  const [framing, setFraming] = useState<FramingTemplateV1>(() => defaultEditableFramingTemplate());
  const [referenceFrame, setReferenceFrame] = useState<PreviewReferenceFrame | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    setReferenceFrame(null);
    setFraming(current => defaultEditableFramingTemplate(current.layout));
    if (!file) { setLocalUrl(null); return; }
    const url = URL.createObjectURL(file);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const config = useMemo<ProjectConfigDto>(() => ({
    clipType: "viral_clips", durationMode: "auto", durationMinSec: 15, durationMaxSec: 60,
    resolvedDurationMinSec: 15, resolvedDurationMaxSec: 60, aspectRatio: "9:16",
    language: "en", qualityMode: "balanced", timeframeStartSec: 0, timeframeEndSec: 0,
    autoHook: false, smartReframing: false, aiMusic: false, captionStyle: "default",
    fontFamily: "sans-serif", primaryColor: "#ffffff", accentColor: "#b8f842",
    splitScreenEnabled, splitScreenPreset: splitScreenEnabled ? "kinetic_abstract" : null,
    splitRatio: "50:50", captionEnabled
  }), [captionEnabled, splitScreenEnabled]);
  const url = file ? localUrl : initialPreview?.mediaUrl ?? sampleVideo;
  const cues = file ? noCues : initialPreview?.cues ?? sampleCues;
  const startSec = file ? 0 : initialPreview?.startSec ?? 0;
  const framedConfig = useMemo(() => ({ ...config, framingTemplate: framing, splitScreenEnabled: framing.layout !== "stacked" && config.splitScreenEnabled }), [config, framing]);

  if (localServer) return <LocalYouTubeLab config={config} toggleCaptions={setCaptionEnabled} toggleSplit={setSplitScreenEnabled} />;

  return <main className="local-preview">
    <header className="local-preview-header">
      <div><h1>Virality preview</h1><p>540 × 960 · Browser rendering</p></div>
      <span className="local-preview-status">Local only</span>
    </header>
    <div className="local-preview-grid">
      <section className="local-preview-player" aria-label="Preview player">
        {url && <MomentPreviewPlayer key={url} url={url} config={framedConfig}
          cues={cues} startSec={startSec} draftStart={startSec}
          draftEnd={file ? Number.MAX_SAFE_INTEGER : initialPreview?.endSec ?? Number.MAX_SAFE_INTEGER} summary="Local preview" onReferenceFrame={setReferenceFrame} onError={() => setFailed(true)} />}
        {failed && <p role="alert">This video could not be decoded. Try an H.264 MP4 or a browser-compatible WebM.</p>}
      </section>
      <div className="local-preview-editor-column"><section className="local-preview-controls" aria-label="Preview settings">
        <h2>Source</h2>
        <p>{file?.name ?? initialPreview?.title ?? "Sample podcast footage"}</p>
        <label className="local-preview-file">Choose your own video
          <input type="file" accept="video/*" onChange={event => setFile(event.target.files?.[0] ?? null)} />
        </label>
        {file && <button type="button" onClick={() => setFile(null)}>{initialPreview ? "Use YouTube excerpt instead" : "Use sample instead"}</button>}
        <h2>Preview settings</h2>
        <label><input type="checkbox" checked={captionEnabled} disabled={!cues.length}
          onChange={event => setCaptionEnabled(event.target.checked)} /> {initialPreview ? "Transcript captions" : "Sample captions"}</label>
        <label><input type="checkbox" checked={framedConfig.splitScreenEnabled} disabled={framing.layout === "stacked"}
          onChange={event => setSplitScreenEnabled(event.target.checked)} /> Split-screen background</label>
        <p className="local-preview-note">{file ? "Your file stays on this device. Transcription is not run by this offline test." : initialPreview ? "This is a bounded YouTube excerpt. Playback uses the local extracted video; no additional download or encode is needed." : "Sample footage is silent and captions are illustrative."}</p>
        <p className="local-preview-note">Playback, seeking and framing use the same canvas player as the moment review screen. No upload or export is needed.</p>
      </section>
      {url && <LocalCameraEditor config={framedConfig} framing={framing} referenceFrame={referenceFrame}
        sourceKey={file ? localUrl ?? "local-file" : initialPreview ? "youtube-excerpt" : "sample"} onChangeFraming={setFraming} toggleSplit={setSplitScreenEnabled} />}
      </div>
    </div>
  </main>;
}

createRoot(document.getElementById("root")!).render(<PreviewSandbox />);
