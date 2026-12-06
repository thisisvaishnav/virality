import { useEffect, useState } from "react";
import { ApiClientError, api } from "../lib/api.js";

export type DeleteTarget =
  | { kind: "clip"; id: string; title: string }
  | { kind: "source"; id: string; title: string }
  | { kind: "project"; id: string; title: string };

export interface DeleteConfirmationModalProps {
  target: DeleteTarget | null;
  onClose: () => void;
  onDeleted: (result: {
    target: DeleteTarget;
    preservedPublishedPostsCount: number;
  }) => void;
}

const IMPACT_COPY: Record<
  DeleteTarget["kind"],
  {
    noun: string;
    buttonLabel: string;
    removals: readonly string[];
  }
> = {
  clip: {
    noun: "clip",
    buttonLabel: "Delete clip",
    removals: [
      "Rendered clip media file and caption tracks (.vtt and cues) in Virality",
      "Any unpublished draft or scheduled publishing copy attached to this clip"
    ]
  },
  source: {
    noun: "source video",
    buttonLabel: "Delete source",
    removals: [
      "Source video file/reference and cached transcripts for this source",
      "Future re-analysis and reruns on this source (existing rendered clips remain until their retention window ends)"
    ]
  },
  project: {
    noun: "project",
    buttonLabel: "Delete project",
    removals: [
      "The project's source video reference and cached transcripts",
      "All discovered candidate moments, rendered clips, and caption tracks",
      "All unpublished draft and scheduled publishing copy inside Virality"
    ]
  }
};

export function DeleteConfirmationModal({
  target,
  onClose,
  onDeleted
}: DeleteConfirmationModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setError(null);
      setSubmitting(false);
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [target, submitting, onClose]);

  if (!target) {
    return null;
  }

  const copy = IMPACT_COPY[target.kind];

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    try {
      let preserved = 0;
      if (target.kind === "clip") {
        const res = await api.deleteClip(target.id);
        preserved = res.preservedPublishedPostsCount;
      } else if (target.kind === "source") {
        const res = await api.deleteSource(target.id);
        preserved = res.preservedPublishedPostsCount;
      } else {
        const res = await api.deleteProject(target.id);
        preserved = res.preservedPublishedPostsCount;
      }
      onDeleted({ target, preservedPublishedPostsCount: preserved });
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : `Could not delete ${copy.noun}.`
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
      data-testid="delete-confirmation-modal"
    >
      <div className="modal-panel card stack-md">
        <div className="row-between">
          <span className="badge badge-warn">Confirm deletion</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={submitting}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className="stack-sm">
          <h2 id="delete-modal-title" style={{ margin: 0, fontSize: "1.25rem" }}>
            Delete {copy.noun} &ldquo;{target.title}&rdquo;?
          </h2>
          <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
            This action permanently removes the following items from Virality:
          </p>
        </div>

        <ul
          className="pricing-specs"
          data-testid="delete-impact-summary"
          style={{ margin: 0 }}
        >
          {copy.removals.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        <div
          className="card-subtle"
          data-testid="delete-published-guarantee"
          style={{ borderColor: "rgba(197, 250, 82, 0.35)" }}
        >
          <strong style={{ fontSize: "0.875rem", color: "var(--lime)" }}>
            Already-published social posts remain untouched
          </strong>
          <p className="muted" style={{ margin: "4px 0 0", fontSize: "0.8125rem" }}>
            Deleting inside Virality never deletes or alters YouTube Shorts or Instagram
            Reels posts that have already been published.
          </p>
        </div>

        {error ? (
          <p className="error-text" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        ) : null}

        <div className="row-between">
          <button
            type="button"
            className="btn"
            data-testid="cancel-delete-btn"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{
              background: "var(--danger)",
              color: "#ffffff",
              borderColor: "transparent"
            }}
            data-testid="confirm-delete-btn"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? "Deleting..." : copy.buttonLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
