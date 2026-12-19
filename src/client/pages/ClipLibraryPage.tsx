import { useEffect, useRef, useState } from "react";
import type { ApprovalStatus, BoardClipDto } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { Button, Card } from "../components/shadcn/primitives.js";
import { Icon } from "../components/ui/index.js";
import { api, ApiClientError } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { formatDuration } from "../lib/format.js";
import { Link } from "../lib/router.js";
import "./clip-library.css";

type LibraryMode = "all" | "favorites";
type LibraryData =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; clips: BoardClipDto[] };

const STATUS_LABELS: Record<ApprovalStatus, string> = {
  ready: "Ready",
  needs_review: "Needs review",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published"
};

function favoritesFromStorage(key: string): { clips: Set<string>; works: boolean } {
  try {
    const raw = window.localStorage.getItem(key);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return {
      clips: new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []),
      works: true
    };
  } catch {
    return { clips: new Set(), works: false };
  }
}

function LibraryClipCard({
  clip,
  starred,
  onToggleFavorite
}: {
  clip: BoardClipDto;
  starred: boolean;
  onToggleFavorite: (id: string) => void;
}) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const togglePlay = async () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      objectUrlRef.current = null;
      setPreviewUrl(null);
      setPlayError(null);
      return;
    }
    if (!clip.mediaUrl || loading) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setPlayError(null);
    try {
      const blob = await api.fetchClipMediaBlob(clip.mediaUrl, controller.signal);
      if (controller.signal.aborted) return;
      const nextUrl = URL.createObjectURL(blob);
      objectUrlRef.current = nextUrl;
      setPreviewUrl(nextUrl);
    } catch {
      if (!controller.signal.aborted) setPlayError("Could not play clip right now.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <Card as="li" className="sv-clip-library-card" data-testid={`library-clip-${clip.id}`}>
      <div className="sv-clip-library-card-header">
        <span className="sv-clip-library-icon" aria-hidden="true"><Icon name="movie" size={21} /></span>
        <Button
          type="button"
          className="sv-clip-library-star"
          aria-label={`Favorite ${clip.title}`}
          aria-pressed={starred}
          title={starred ? "Remove from favorites" : "Add to favorites"}
          onClick={() => onToggleFavorite(clip.id)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="m12 2.8 2.8 5.7 6.3.9-4.5 4.4 1 6.3-5.6-3-5.6 3 1-6.3-4.5-4.4 6.3-.9L12 2.8Z"
              fill={starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
        </Button>
      </div>
      <h2>{clip.title}</h2>
      <p className="sv-clip-library-project">{clip.projectTitle}</p>
      {previewUrl ? (
        <video
          className="sv-clip-library-video"
          data-testid={`library-clip-video-${clip.id}`}
          src={previewUrl}
          controls
          autoPlay
          playsInline
          aria-label={`Play clip ${clip.title}`}
        />
      ) : null}
      {playError ? <p role="status">{playError}</p> : null}
      <div className="sv-clip-library-card-footer">
        <p>
          {formatDuration(clip.durationSec)} · {clip.resolution}
          {" · "}{clip.isExpired ? "Expired" : STATUS_LABELS[clip.approvalStatus]}
        </p>
        <div className="sv-clip-library-actions">
          {clip.mediaUrl && !clip.isExpired ? (
            <>
              <Button
                type="button"
                disabled={loading}
                aria-label={`${previewUrl ? "Close" : "Play"} ${clip.title}`}
                onClick={() => void togglePlay()}
              >
                {loading ? "Loading…" : previewUrl ? "Close" : "Play"}
              </Button>
              <Button
                type="button"
                aria-label={`Download ${clip.title}`}
                onClick={() => void api.downloadClipMedia(
                  clip.mediaUrl!,
                  `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                )}
              >
                Download
              </Button>
            </>
          ) : null}
          <Link to={`/dashboard/projects/${encodeURIComponent(clip.projectId)}`}
            aria-label={`Open clips for ${clip.title}`}>Open clips</Link>
        </div>
      </div>
    </Card>
  );
}

function ClipLibraryContent({ mode, workspaceId, scopeKey }: {
  mode: LibraryMode;
  workspaceId: string;
  scopeKey: string;
}) {
  const [data, setData] = useState<LibraryData>({ state: "loading" });
  const [favorites, setFavorites] = useState(() => favoritesFromStorage(scopeKey));
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    void api.getBoard({ workspaceId }).then(
      ({ clips }) => {
        if (active) setData({ state: "ready", clips: clips.filter((clip) => clip.renderStatus === "ready") });
      },
      (error: unknown) => {
        if (active) setData({
          state: "error",
          message: error instanceof ApiClientError ? error.message : "Your clips couldn’t be loaded. Try again."
        });
      }
    );
    return () => { active = false; };
  }, [workspaceId, refresh]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === scopeKey || event.key === null) setFavorites(favoritesFromStorage(scopeKey));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [scopeKey]);

  function toggleFavorite(id: string) {
    const clips = new Set(favorites.clips);
    if (clips.has(id)) clips.delete(id);
    else clips.add(id);
    try {
      window.localStorage.setItem(scopeKey, JSON.stringify([...clips]));
      setFavorites({ clips, works: true });
    } catch {
      setFavorites({ clips, works: false });
    }
  }

  const visibleClips = data.state === "ready"
    ? data.clips.filter((clip) => mode === "all" || favorites.clips.has(clip.id))
    : [];
  const title = mode === "favorites" ? "Favorites" : "All Clips";

  return (
    <section className="sv-clip-library" aria-labelledby="clip-library-title" data-testid="clip-library">
      <header className="sv-clip-library-header">
        <p className="sv-clip-library-kicker">Library</p>
        <h1 id="clip-library-title">{title}</h1>
        <p>
          {mode === "favorites"
            ? "Starred clips in the current workspace."
            : "Rendered clips in the current workspace."}
        </p>
      </header>
      <nav className="sv-clip-library-tabs" aria-label="Clip library">
        <Link to="/dashboard/library" aria-current={mode === "all" ? "page" : undefined}>All Clips</Link>
        <Link to="/dashboard/library/favorites" aria-current={mode === "favorites" ? "page" : undefined}>Favorites</Link>
      </nav>
      <p className="sv-clip-library-storage" role="status">
        {favorites.works
          ? "Favorites are saved in this browser only."
          : "Browser storage is unavailable. Favorites are temporary."}
      </p>
      {data.state === "loading" ? (
        <p className="sv-clip-library-notice" role="status">Loading clips…</p>
      ) : data.state === "error" ? (
        <Card className="sv-clip-library-empty">
          <p role="alert">{data.message}</p>
          <Button
            type="button"
            onClick={() => {
              setData({ state: "loading" });
              setRefresh((current) => current + 1);
            }}
          >
            Try again
          </Button>
        </Card>
      ) : visibleClips.length ? (
        <ul className="sv-clip-library-grid" aria-label={title}>
          {visibleClips.map((clip) => (
            <LibraryClipCard
              key={clip.id}
              clip={clip}
              starred={favorites.clips.has(clip.id)}
              onToggleFavorite={toggleFavorite}
            />
          ))}
        </ul>
      ) : (
        <Card className="sv-clip-library-empty">
          <h2>{mode === "favorites" ? "No favorites yet" : "No clips yet"}</h2>
          <p>
            {mode === "favorites"
              ? "Star a clip in All Clips to find it here."
              : "Clips appear here after they finish rendering."}
          </p>
          <Link to={mode === "favorites" ? "/dashboard/library" : "/dashboard"}>
            {mode === "favorites" ? "Browse all clips" : "Go to dashboard"}
          </Link>
        </Card>
      )}
    </section>
  );
}

export function ClipLibraryPage({ mode }: { mode: LibraryMode }) {
  const { session } = useAuth();
  if (!session) return null;
  const workspaceId = session.activeWorkspace.id;
  const actor = session.actor.seatId ?? "owner";
  // Members sharing an account should not inherit the owner's or another seat's favorites.
  const scopeKey = `virality.clipFavorites.v1:${session.user.id}:${actor}:${workspaceId}`;
  return (
    <AppShell dashboard>
      <ClipLibraryContent key={scopeKey} mode={mode} workspaceId={workspaceId} scopeKey={scopeKey} />
    </AppShell>
  );
}
