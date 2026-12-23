import { useEffect, useState, useMemo, type FormEvent } from "react";
import type {
  AspectRatio,
  CandidateMomentDto,
  ProjectConfigDto,
  TranscriptCueDto
} from "../../../shared/types.js";
import { MomentPreviewCache } from "../../lib/moment-preview-cache.js";
import { MomentVideoPreview } from "./MomentVideoPreview.js";
import { YouTubeSourcePlayer } from "./YouTubeSourcePlayer.js";
import { formatDuration } from "../../lib/format.js";
import {
  Field,
  HardwareChassis,
  Icon,
  Input,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../ui/index.js";

export interface MomentDetailPanelProps {
  activeMoment: CandidateMomentDto;
  aspectRatio: AspectRatio;
  config: ProjectConfigDto;
  totalDuration: number;
  transcriptCues: readonly TranscriptCueDto[];
  savingBoundaries: boolean;
  previewProjectId?: string;
  youtubeVideoId?: string;
  onSaveBoundaries: (momentId: string, startSec: number, endSec: number) => Promise<void>;
}

/**
 * Sticky moment preview, transcript context, and in/out boundary editor panel.
 */
export function MomentDetailPanel({
  activeMoment,
  aspectRatio,
  config,
  totalDuration,
  transcriptCues,
  savingBoundaries,
  previewProjectId,
  youtubeVideoId,
  onSaveBoundaries
}: MomentDetailPanelProps) {
  const previewCache = useMemo(() => new MomentPreviewCache(), [previewProjectId]);
  useEffect(() => {
    const timer = window.setInterval(() => previewCache.sweep(), 15_000);
    return () => { window.clearInterval(timer); previewCache.clear(); };
  }, [previewCache]);
  const [editStartSec, setEditStartSec] = useState<number>(activeMoment.startSec);
  const [editEndSec, setEditEndSec] = useState<number>(activeMoment.endSec);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [previewSec, setPreviewSec] = useState<number>(activeMoment.startSec);

  useEffect(() => {
    setEditStartSec(activeMoment.startSec);
    setEditEndSec(activeMoment.endSec);
    setIsPlayingPreview(false);
    setPreviewSec(activeMoment.startSec);
  }, [activeMoment.id, activeMoment.startSec, activeMoment.endSec]);

  useEffect(() => {
    if (!isPlayingPreview || youtubeVideoId) {
      return;
    }
    const timer = window.setInterval(() => {
      setPreviewSec((prev) => {
        if (prev + 1 >= activeMoment.endSec) {
          setIsPlayingPreview(false);
          return activeMoment.startSec;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPlayingPreview, activeMoment, youtubeVideoId]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSaveBoundaries(activeMoment.id, editStartSec, editEndSec);
  };

  return (
    <aside className="sv-review-detail-sticky">
      <HardwareChassis
        showScrews
        screwSize="sm"
        className="sv-card-pad sv-stack-md"
        data-testid="moment-detail-panel"
      >
        <div className="sv-row-between sv-row-wrap sv-gap-sm">
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>Active #{activeMoment.rankOrder}</span>
          </SkeuoBadge>
          <Typography variant="label-sm" tone="muted" tabularNums>
            {formatDuration(activeMoment.startSec)} –{" "}
            {formatDuration(activeMoment.endSec)} ({activeMoment.predictedLengthSec}s)
          </Typography>
        </div>

        <Typography as="h2" variant="title-lg" tone="default">
          {activeMoment.summary}
        </Typography>

        <RecessedWell
          className="sv-review-preview-frame"
          data-testid="moment-preview-box"
        >
          <div className="sv-row-between sv-row-wrap sv-w-full sv-gap-sm">
            <SkeuoBadge variant="tab" size="sm">
              {aspectRatio}
            </SkeuoBadge>
            {!previewProjectId && !youtubeVideoId ? (
              <Typography variant="label-sm" tone="muted" tabularNums>
                Transcript playhead: {formatDuration(previewSec)} / {formatDuration(activeMoment.endSec)}
              </Typography>
            ) : null}
          </div>
          <Typography
            as="p"
            variant="body-md"
            tone="default"
            className="sv-weight-semibold"
          >
            {activeMoment.transcriptExcerpt}
          </Typography>
          {previewProjectId ? (
            <MomentVideoPreview
              key={`${previewProjectId}:${activeMoment.id}:${activeMoment.startSec}:${activeMoment.endSec}`}
              projectId={previewProjectId}
              momentId={activeMoment.id}
              startSec={activeMoment.startSec}
              endSec={activeMoment.endSec}
              partial={activeMoment.endSec - activeMoment.startSec > 60}
              config={config}
              cues={transcriptCues}
              draftStart={editStartSec}
              draftEnd={editEndSec}
              summary={activeMoment.summary}
              cache={previewCache}
              youtubeVideoId={youtubeVideoId}
            />
          ) : youtubeVideoId ? (
            isPlayingPreview ? <div className="sv-stack-xs sv-w-full">
              <YouTubeSourcePlayer videoId={youtubeVideoId} startSec={activeMoment.startSec} endSec={activeMoment.endSec} />
              <SkeuoButton variant="tab" size="sm" onClick={() => setIsPlayingPreview(false)}>Hide source</SkeuoButton>
            </div> : <SkeuoButton variant="tab" size="sm" onClick={() => setIsPlayingPreview(true)}>Play original now</SkeuoButton>
          ) : (
            <SkeuoButton variant="tab" size="sm" onClick={() => setIsPlayingPreview((prev) => !prev)}>
              <Icon name="play_arrow" size={15} />
              <span>{isPlayingPreview ? "Pause preview" : "Preview moment"}</span>
            </SkeuoButton>
          )}
        </RecessedWell>

        <div className="sv-stack-sm">
          <Typography as="h3" id="moment-transcript-heading" variant="title-md" tone="default">
            Transcript around moment
          </Typography>
          <RecessedWell
            className="sv-well-pad sv-stack-xs sv-review-transcript-box"
            data-testid="moment-transcript-excerpt"
            tabIndex={0}
            role="region"
            aria-labelledby="moment-transcript-heading"
          >
            {transcriptCues.length > 0 ? (
              transcriptCues.map((cue, idx) => {
                const overlaps =
                  cue.endSec >= activeMoment.startSec &&
                  cue.startSec <= activeMoment.endSec;
                return (
                  <div
                    key={`${cue.startSec}-${idx}`}
                    className={`sv-review-transcript-cue ${
                      overlaps ? "is-highlighted" : ""
                    }`}
                  >
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      {formatDuration(cue.startSec)}
                    </Typography>
                    <Typography variant="body-md" tone="default" className="sv-text-md">
                      {cue.text}
                    </Typography>
                  </div>
                );
              })
            ) : (
              <Typography as="p" variant="body-md" tone="default" className="sv-text-md">
                {activeMoment.transcriptExcerpt}
              </Typography>
            )}
          </RecessedWell>
        </div>

        <form className="sv-stack-sm" onSubmit={handleSubmit}>
          <Typography as="h3" variant="title-md" tone="default">
            Adjust in/out boundaries
          </Typography>
          <div className="sv-review-timeframe-row">
            <Field htmlFor="moment-edit-start" label="In boundary (sec)">
              <Input
                id="moment-edit-start"
                type="number"
                min={0}
                max={Math.max(0, editEndSec - 1)}
                value={editStartSec}
                onChange={(event) =>
                  setEditStartSec(Math.max(0, Number(event.target.value) || 0))
                }
              />
            </Field>
            <Field htmlFor="moment-edit-end" label="Out boundary (sec)">
              <Input
                id="moment-edit-end"
                type="number"
                min={1}
                max={totalDuration}
                value={editEndSec}
                onChange={(event) =>
                  setEditEndSec(Math.max(1, Number(event.target.value) || 1))
                }
              />
            </Field>
          </div>
          <div className="sv-row-between-wrap">
            <Typography variant="label-sm" tone="muted" tabularNums>
              New length: {Math.max(0, Math.round(editEndSec - editStartSec))}s
            </Typography>
            <SkeuoButton
              type="submit"
              variant="lime"
              size="sm"
              disabled={savingBoundaries}
            >
              {savingBoundaries ? "Saving..." : "Save boundaries"}
            </SkeuoButton>
          </div>
        </form>
      </HardwareChassis>
    </aside>
  );
}
