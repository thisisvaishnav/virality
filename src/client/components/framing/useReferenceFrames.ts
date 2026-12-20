import { useEffect, useState } from "react";
import type { SourceDto } from "../../../shared/types.js";
import { api, ApiClientError } from "../../lib/api.js";
import { REFERENCE_FRAME_FRACTIONS, type ReferenceFrameFraction } from "../../lib/reference-frame.js";

type Frame = { url: string; timeSec: number };
type FrameSet = Partial<Record<ReferenceFrameFraction, Frame>>;
type LoadState = { key: string; frames: FrameSet; pending: boolean; error: string | null };
const DEFAULT_FRAME = 0.36;

function savedFraction(sourceId: string, fallback: ReferenceFrameFraction): ReferenceFrameFraction {
  try {
    const value = Number(sessionStorage.getItem(`virality.reference-frame.${sourceId}`));
    return REFERENCE_FRAME_FRACTIONS.find(fraction => fraction === value) ?? fallback;
  } catch { return fallback; }
}

export function useReferenceFrames(source: SourceDto | null, saved: ReferenceFrameFraction = DEFAULT_FRAME) {
  const id = source?.id;
  const ready = Boolean(id && source?.status === "ready" && !source?.isExpired && source.durationSec > 0);
  const [revision, setRevision] = useState(0);
  const key = ready ? `${id}:${revision}` : "";
  const [state, setState] = useState<LoadState>({ key: "", frames: {}, pending: false, error: null });
  const [selection, setSelection] = useState<{ key: string; fraction: ReferenceFrameFraction } | null>(null);
  const preferred = id ? savedFraction(id, saved) : DEFAULT_FRAME;
  const selected = selection?.key === key ? selection.fraction : preferred;

  useEffect(() => {
    if (!ready || !id) {
      setState({ key: "", frames: {}, pending: false, error: null });
      return;
    }
    const controller = new AbortController();
    const urls: string[] = [];
    const frames: FrameSet = {};
    setState({ key, frames: {}, pending: true, error: null });
    const order = [preferred, ...REFERENCE_FRAME_FRACTIONS.filter(fraction => fraction !== preferred)];
    void (async () => {
      let error: string | null = null;
      for (const fraction of order) {
        try {
          const result = await api.referenceFrame(id, fraction, controller.signal);
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(result.blob);
          urls.push(url);
          frames[fraction] = { url, timeSec: result.timeSec };
          setState({ key, frames: { ...frames }, pending: true, error });
        } catch (cause) {
          if (controller.signal.aborted) return;
          error = cause instanceof Error ? cause.message : "Source frame could not be loaded.";
          if (cause instanceof ApiClientError && [401, 403, 404, 409, 422].includes(cause.status)) break;
        }
      }
      if (!controller.signal.aborted) {
        setState({ key, frames: { ...frames }, pending: false, error });
        const available = order.find(fraction => frames[fraction]);
        if (!frames[preferred] && available !== undefined) {
          setSelection(current => current?.key === key ? current : { key, fraction: available });
        }
      }
    })();
    return () => {
      controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [key, ready, id]);

  const frames = state.key === key ? state.frames : {};
  const frame = frames[selected];
  return {
    frames, selected, frame,
    pending: ready && (state.key !== key || state.pending),
    error: state.key === key ? state.error : null,
    select(fraction: ReferenceFrameFraction) {
      if (!id || !frames[fraction]) return;
      setSelection({ key, fraction });
      try { sessionStorage.setItem(`virality.reference-frame.${id}`, String(fraction)); } catch { /* Storage is optional. */ }
    },
    retry() { setRevision(value => value + 1); }
  };
}
