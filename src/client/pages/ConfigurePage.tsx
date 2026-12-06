import { useEffect, useState } from "react";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  CLIP_TYPE_LABELS,
  type AspectRatio,
  type ClipType
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";

function isClipType(value: string): value is ClipType {
  return (CLIP_TYPES as readonly string[]).includes(value);
}

function isAspectRatio(value: string): value is AspectRatio {
  return (ASPECT_RATIOS as readonly string[]).includes(value);
}

export function ConfigurePage() {
  const { session, refreshSession } = useAuth();
  const ws = session?.activeWorkspace;

  const [sourceUrl, setSourceUrl] = useState(session?.pendingSource?.url ?? "");
  const [clipType, setClipType] = useState<ClipType>(ws?.defaultClipType ?? "viral_clips");
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(ws?.aspectRatio ?? "9:16");
  const [autoHook, setAutoHook] = useState<boolean>(ws?.autoHook ?? true);
  const [smartReframing, setSmartReframing] = useState<boolean>(
    ws?.smartReframing ?? true
  );
  const [aiMusic, setAiMusic] = useState<boolean>(ws?.aiMusic ?? false);
  const [splitScreenEnabled, setSplitScreenEnabled] = useState<boolean>(
    ws?.splitScreenEnabled ?? false
  );

  useEffect(() => {
    if (session?.pendingSource?.url && !sourceUrl) {
      setSourceUrl(session.pendingSource.url);
    }
  }, [session?.pendingSource?.url, sourceUrl]);

  useEffect(() => {
    if (!ws) {
      return;
    }
    setClipType(ws.defaultClipType);
    setAspectRatio(ws.aspectRatio);
    setAutoHook(ws.autoHook);
    setSmartReframing(ws.smartReframing);
    setAiMusic(ws.aiMusic);
    setSplitScreenEnabled(ws.splitScreenEnabled);
  }, [ws]);

  if (!session || !ws) {
    return null;
  }

  const handleDismissPending = async () => {
    await api.clearPendingSource();
    setSourceUrl("");
    await refreshSession();
  };

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="stack-sm">
          <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Configure Clip Run</h1>
          <p className="muted" style={{ margin: 0 }}>
            Prefilled from <strong>{ws.name}</strong>. Override only what differs for this
            video.
          </p>
        </div>

        {session.pendingSource ? (
          <div className="pending-source-banner" data-testid="configure-pending-source">
            <div className="row-between">
              <strong>Pending video preserved from signup</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleDismissPending()}
              >
                Clear
              </button>
            </div>
            <span className="pending-source-url">{session.pendingSource.url}</span>
            {session.pendingSource.meta?.title ? (
              <span style={{ fontSize: "0.875rem" }}>
                {session.pendingSource.meta.title}
              </span>
            ) : null}
          </div>
        ) : null}

        <section className="card stack-md">
          <div className="field">
            <label htmlFor="configure-source-url">YouTube source URL</label>
            <input
              id="configure-source-url"
              type="url"
              className="input"
              placeholder="Paste a YouTube link"
              value={sourceUrl}
              onChange={(event) => setSourceUrl(event.target.value)}
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="configure-clip-type">1. Clip type</label>
              <select
                id="configure-clip-type"
                className="input"
                value={clipType}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isClipType(next)) {
                    setClipType(next);
                  }
                }}
              >
                {CLIP_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {CLIP_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="configure-aspect-ratio">2. Aspect ratio</label>
              <select
                id="configure-aspect-ratio"
                className="input"
                value={aspectRatio}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isAspectRatio(next)) {
                    setAspectRatio(next);
                  }
                }}
              >
                {ASPECT_RATIOS.map((ratio) => (
                  <option key={ratio} value={ratio}>
                    {ratio}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="stack-sm">
            <span style={{ fontWeight: 600, fontSize: "0.9375rem" }}>3. Enhancements</span>
            <div className="kv-list">
              <label className="kv-item" style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={autoHook}
                  onChange={(event) => setAutoHook(event.target.checked)}
                />
                <span>Auto Hook ({autoHook ? "On" : "Off"})</span>
              </label>

              <label className="kv-item" style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={smartReframing}
                  onChange={(event) => setSmartReframing(event.target.checked)}
                />
                <span>Smart Reframing ({smartReframing ? "On" : "Off"})</span>
              </label>

              <label className="kv-item" style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={aiMusic}
                  onChange={(event) => setAiMusic(event.target.checked)}
                />
                <span>AI Music ({aiMusic ? "On" : "Off"})</span>
              </label>

              <label className="kv-item" style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={splitScreenEnabled}
                  onChange={(event) => setSplitScreenEnabled(event.target.checked)}
                />
                <span>
                  Background / Split-screen video ({splitScreenEnabled ? "On" : "Off"})
                </span>
              </label>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
