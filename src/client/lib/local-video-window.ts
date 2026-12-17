import {
  MP4, QTFF, WEBM, BlobSource, Conversion, Input, Mp4OutputFormat, Output, StreamTarget
} from "mediabunny";
import { MULTIPART_UPLOAD_MAX_BYTES } from "../../shared/media-limits.js";

export function readVideoWindow(startText: string, endText: string) {
  const start = Number(startText);
  const end = Number(endText);
  if (!startText.trim() || !endText.trim() || !Number.isFinite(start) || !Number.isFinite(end) ||
      start < 0 || end - start < 15 || end - start > 60) {
    throw new Error("Enter a start and end in seconds, 15–60 seconds apart.");
  }
  return { start, end };
}

export async function prepareVideoWindow(file: File, startText: string, endText: string): Promise<File> {
  const trim = readVideoWindow(startText, endText);
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
  try {
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video) throw new Error("Choose an original file with a video track.");
    if (trim.end > await video.computeDuration()) {
      throw new Error("The end timestamp is past the end of this video.");
    }

    const parts: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    const target = new StreamTarget(new WritableStream({
      write({ position, data }) {
        if (position !== bytes || bytes + data.byteLength > MULTIPART_UPLOAD_MAX_BYTES) {
          throw new Error("The selected clip exceeds the browser upload limit. Choose a shorter range.");
        }
        parts.push(data.slice());
        bytes += data.byteLength;
      }
    }));
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target });
    const conversion = await Conversion.init({ input, output, trim, tracks: "primary", tags: {}, showWarnings: false });
    if (!conversion.isValid || !conversion.utilizedTracks.includes(video) ||
        (audio && !conversion.utilizedTracks.includes(audio))) {
      throw new Error("This browser can’t trim the video and audio in this file. Try an H.264/AAC MP4.");
    }
    await conversion.execute();
    if (!bytes) throw new Error("No video frames were found in that range.");
    return new File(parts, "selected-window.mp4", { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}
