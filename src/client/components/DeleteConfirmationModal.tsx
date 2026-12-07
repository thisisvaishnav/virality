import { useEffect, useState } from "react";
import { ApiClientError, api } from "../lib/api.js";
import {
  Banner,
  Icon,
  Modal,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed
} from "./ui/index.js";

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
    }
  }, [target]);

  const copy = target ? IMPACT_COPY[target.kind] : IMPACT_COPY.project;

  const handleConfirm = async () => {
    if (!target) {
      return;
    }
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
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      closeDisabled={submitting}
      size="sm"
      showScrews
      testId="delete-confirmation-modal"
      titleId="delete-modal-title"
      eyebrow={
        <SkeuoBadge variant="warning" size="sm">
          <StatusLed size={7} tone="warning" />
          <span>Confirm deletion</span>
        </SkeuoBadge>
      }
      title={target ? <>Delete {copy.noun} &ldquo;{target.title}&rdquo;?</> : undefined}
      subtitle="This action permanently removes the following items from Virality:"
      footer={
        <>
          <SkeuoButton
            variant="tab"
            size="md"
            data-testid="cancel-delete-btn"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </SkeuoButton>
          <SkeuoButton
            variant="danger"
            size="md"
            data-testid="confirm-delete-btn"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            <Icon name="delete" size={16} />
            <span>{submitting ? "Deleting..." : copy.buttonLabel}</span>
          </SkeuoButton>
        </>
      }
    >
      <RecessedWell className="sv-well-pad">
        <ul
          data-testid="delete-impact-summary"
          style={{
            margin: 0,
            paddingLeft: "18px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            fontSize: "13px",
            lineHeight: "19px",
            color: "var(--sv-dark-on-surface-variant)"
          }}
        >
          {copy.removals.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </RecessedWell>

      <Banner
        tone="lime"
        icon="check_circle"
        testId="delete-published-guarantee"
        title="Already-published social posts remain untouched"
      >
        Deleting inside Virality never deletes or alters YouTube Shorts or Instagram
        Reels posts that have already been published.
      </Banner>

      {error ? (
        <Banner tone="danger" role="alert">
          {error}
        </Banner>
      ) : null}
    </Modal>
  );
}
