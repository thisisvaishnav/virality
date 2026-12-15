import { useEffect, useRef, useState } from "react";
import { api, ApiClientError } from "../../lib/api.js";
import { Banner, Icon, SkeuoButton, Typography } from "../ui/index.js";

export function YouTubeMomentPreview({ projectId, momentId, partial }: {
  projectId: string;
  momentId: string;
  partial: boolean;
}) {
  const [url, setUrl] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry: boolean }>();
  const request = useRef<AbortController>(undefined);
  const objectUrl = useRef<string>(undefined);
  useEffect(() => () => {
    request.current?.abort();
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
  }, []);

  const start = async () => {
    if (loading) return;
    const controller = new AbortController();
    request.current = controller;
    setFailure(undefined);
    setLoading(true);
    try {
      const blob = await api.previewYouTubeMoment(projectId, momentId, controller.signal);
      if (controller.signal.aborted) return;
      objectUrl.current = URL.createObjectURL(blob);
      setUrl(objectUrl.current);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(error instanceof ApiClientError
        ? { message: error.message, retry: error.status >= 500 }
        : { message: "Preview didn’t load. Try again.", retry: true });
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <div className="sv-stack-xs sv-w-full">
      <Typography variant="label-sm" tone="muted">
        {partial ? "First 60 seconds · low-resolution source preview" : "Low-resolution source preview · no export or processing minutes"}
      </Typography>
      {url ? (
        <video className="sv-moment-preview-video" data-testid="moment-preview-video" src={url}
          autoPlay playsInline controls aria-label="Selected moment source preview" onError={() => {
            URL.revokeObjectURL(url);
            objectUrl.current = undefined;
            setUrl(undefined);
            setFailure({ message: "This preview couldn’t play. Try again or upload the original.", retry: true });
          }} />
      ) : !failure || failure.retry ? (
        <SkeuoButton variant="tab" size="sm" disabled={loading} onClick={() => void start()}>
          <Icon name="play_arrow" size={15} />
          <span>{loading ? "Loading preview…" : failure ? "Retry preview" : "Preview moment"}</span>
        </SkeuoButton>
      ) : null}
      {failure ? (
        <Banner tone="danger" role="status">
          {failure.message} <SkeuoButton to="/dashboard/configure" variant="tab" size="sm">Upload original</SkeuoButton>
        </Banner>
      ) : null}
    </div>
  );
}
