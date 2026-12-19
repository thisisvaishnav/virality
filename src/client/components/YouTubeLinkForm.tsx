import { useRef, useState, type FormEvent } from "react";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { api } from "../lib/api.js";
import { consumeDashboardReturn } from "../lib/auth-helpers.js";
import { useOptionalAuth } from "../lib/auth-context.js";
import {
  clearStoredPendingSource,
  savePendingAuthIntent,
  savePendingSource,
  setPendingUploadFile
} from "../lib/pending-source.js";
import { navigate } from "../lib/router.js";
import { Icon, RecessedInputBar, YouTubeBadgeIcon } from "./ui/index.js";

export function YouTubeLinkForm({ inputId, placeholder }: {
  inputId: string;
  placeholder: string;
}) {
  const auth = useOptionalAuth();
  const loading = auth?.loading ?? false;
  const [sourceUrl, setSourceUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function continueWithLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const url = sourceUrl.trim();
    if (!/^https?:\/\//i.test(url) || !extractYouTubeVideoId(url)) {
      setError("Paste a valid YouTube stream or VOD link.");
      return;
    }
    const pendingSource = { url, meta: null };
    setPendingUploadFile(null);
    savePendingSource(pendingSource);
    if (auth?.session) {
      auth.setSession({ ...auth.session, pendingSource });
      navigate("/dashboard/configure");
    } else {
      consumeDashboardReturn();
      void api.inspectYoutubeMetadata(url).catch(() => undefined);
      navigate("/signup?source=" + encodeURIComponent(url));
    }
  }

  function continueWithFile(file: File) {
    setPendingUploadFile(file);
    clearStoredPendingSource();
    savePendingAuthIntent("upload");
    if (auth?.session) {
      auth.setSession({ ...auth.session, pendingSource: null });
      navigate("/dashboard/configure?source=upload");
    } else {
      consumeDashboardReturn();
      navigate("/signup?mode=upload");
    }
  }

  return (
    <div className="sv-hero-source">
      <RecessedInputBar
        leadingIcon={<YouTubeBadgeIcon width={26} height={18} />}
        inputProps={{
          id: inputId,
          type: "url",
          "aria-label": "Paste a YouTube stream or VOD link",
          "aria-invalid": Boolean(error),
          "aria-describedby": error ? inputId + "-error" : undefined,
          placeholder,
          value: sourceUrl,
          onChange: (event) => {
            setSourceUrl(event.target.value);
            setError(null);
          }
        }}
        submitLabel="Continue"
        disabled={loading}
        onSubmit={continueWithLink}
        belowHint={
          <>
            <span className="sv-hero-source-or">or</span>
            <button type="button" className="sv-hero-upload"
              disabled={loading} onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={20} />
              Upload a video
            </button>
            <input ref={fileInput} type="file" hidden
              accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file && !loading) continueWithFile(file);
              }} />
          </>
        }
        feedback={error ? <p className="sv-hero-source-error" role="alert" id={inputId + "-error"}>{error}</p> : null}
      />
    </div>
  );
}
