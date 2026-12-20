import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ClipLayout, CropRect } from "../../shared/clip-layout.js";
import type { AspectRatio } from "../../shared/types.js";
import { adjustCrop, initialSplitLayout } from "../lib/layout-crops.js";
import "./clip-layout-picker.css";

type Section = "top" | "bottom";
type Action = "move" | "resize";

interface Props {
  layout: ClipLayout;
  onChange: (layout: ClipLayout) => void;
  referenceImageUrl?: string;
  onReferenceReady?: (ready: boolean) => void;
  aspectRatio: AspectRatio;
}

function percent(fraction: number) {
  return `${fraction * 100}%`;
}

export function ClipLayoutPicker({ layout, onChange, referenceImageUrl, onReferenceReady, aspectRatio }: Props) {
  const [image, setImage] = useState<{ url: string; width: number; height: number }>();
  const [failedUrl, setFailedUrl] = useState<string>();
  const ready = image !== undefined && image.url === referenceImageUrl && failedUrl !== referenceImageUrl;
  const previousRatio = useRef(aspectRatio);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ section: Section; action: Action; rect: CropRect; x: number; y: number }>(null);
  useEffect(() => { onReferenceReady?.(ready); }, [ready, onReferenceReady]);

  useEffect(() => {
    if (previousRatio.current === aspectRatio) return;
    if (layout.mode === "top-bottom") {
      if (!ready) return;
      onChange(initialSplitLayout(aspectRatio, image.width, image.height));
    }
    previousRatio.current = aspectRatio;
  }, [aspectRatio, layout.mode, ready, image, onChange]);

  function reset() {
    if (ready) onChange(initialSplitLayout(aspectRatio, image.width, image.height));
  }

  function apply(section: Section, rect: CropRect) {
    if (layout.mode === "top-bottom") onChange({ ...layout, [section]: rect });
  }

  function start(event: PointerEvent<HTMLButtonElement>, section: Section, action: Action, rect: CropRect) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { section, action, rect, x: event.clientX, y: event.clientY };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    const bounds = stage.current?.getBoundingClientRect();
    if (current && event.currentTarget.hasPointerCapture(event.pointerId) && bounds?.width && bounds.height) {
      apply(current.section, adjustCrop(current.rect, current.action,
        (event.clientX - current.x) / bounds.width, (event.clientY - current.y) / bounds.height));
    }
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, section: Section, action: Action, rect: CropRect) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.05 : 0.01;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    apply(section, adjustCrop(rect, action, dx, dy));
  }

  const split = layout.mode === "top-bottom" && ready ? layout : undefined;
  return (
    <section className="clip-layout-picker" aria-label="Choose clip layout">
      <fieldset>
        <legend>Choose clip layout</legend>
        <label><input type="radio" name="clip-layout" checked={layout.mode === "full-frame"}
          onChange={() => onChange({ mode: "full-frame" })} /> Full frame</label>
        <label><input type="radio" name="clip-layout" checked={layout.mode === "top-bottom"}
          disabled={!ready} onChange={reset} /> Top + bottom</label>
      </fieldset>
      {!ready && <p role="status">{referenceImageUrl && failedUrl !== referenceImageUrl
        ? "Loading the reference frame…"
        : "No reference frame available. You can still use Full frame."}</p>}
      <div className="clip-layout-picker__views" hidden={!referenceImageUrl}>
        <div ref={stage} className="clip-layout-picker__source">
          {referenceImageUrl && <img key={referenceImageUrl} src={referenceImageUrl} alt="Original source reference frame"
            draggable={false} onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) {
                setFailedUrl(undefined);
                setImage({ url: referenceImageUrl, width: naturalWidth, height: naturalHeight });
              }
            }} onError={() => { setImage(undefined); setFailedUrl(referenceImageUrl); }} />}
          {split && (["top", "bottom"] as const).map(section => {
            const rect = split[section];
            return (
              <div key={section} className={`clip-layout-picker__box clip-layout-picker__box--${section}`}
                style={{ left: percent(rect.x), top: percent(rect.y), width: percent(rect.width), height: percent(rect.height) }}>
                {(["move", "resize"] as const).map(action => (
                  <button key={action} type="button" className={`clip-layout-picker__${action}`}
                    aria-label={`${action === "move" ? "Move" : "Resize"} ${section} crop`}
                    onPointerDown={event => start(event, section, action, rect)} onPointerMove={move}
                    onLostPointerCapture={() => { drag.current = null; }}
                    onKeyDown={event => nudge(event, section, action, rect)}>
                    {action === "move" ? section : "↘"}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        {ready && <div className="clip-layout-picker__preview" aria-label="Output preview"
          style={{ aspectRatio: aspectRatio.replace(":", " / ") }}>
          {split ? (["top", "bottom"] as const).map(section => {
            const { x, y, width, height } = split[section];
            return <div key={section} className="clip-layout-picker__panel">
              <img src={referenceImageUrl} alt={`${section} panel`} draggable={false}
                style={{ width: percent(1 / width), height: percent(1 / height), left: percent(-x / width), top: percent(-y / height) }} />
            </div>;
          }) : <img className="clip-layout-picker__full" src={referenceImageUrl} alt="Full frame output" />}
        </div>}
      </div>
      {split && <button type="button" onClick={reset}>Reset crops</button>}
    </section>
  );
}
