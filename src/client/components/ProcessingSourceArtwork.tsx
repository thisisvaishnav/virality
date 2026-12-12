import type { SourceKind } from "../../shared/types.js";

export interface ProcessingSourcePreview {
  title: string;
  kind: SourceKind;
  thumbnail: string | null;
}

export function ProcessingSourceArtwork({ kind, thumbnail }: ProcessingSourcePreview) {
  return (
    <div className="sv-job-source-media" data-source-kind={kind}>
      {thumbnail ? (
        <img
          key={thumbnail}
          src={thumbnail}
          alt=""
          referrerPolicy="no-referrer"
          data-testid="processing-source-thumbnail"
          onError={(event) => { event.currentTarget.hidden = true; }}
        />
      ) : null}
      <span className="sv-job-source-tag">{kind === "youtube" ? "YouTube source" : "Uploaded source"}</span>
    </div>
  );
}
