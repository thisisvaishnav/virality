import { execFileSync } from "node:child_process";

const audio = "aevalsrc=0.6*sin(2*PI*1000*t)*between(t\\,5.5\\,5.8):s=16000:d=37";

export function createTimedClipVideo(path: string, size: string, includeAudio = false): void {
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", `color=black:s=${size}:r=4:d=37`,
    ...(includeAudio ? ["-f", "lavfi", "-i", audio] : []),
    "-vf", [
      "drawbox=x=0:y=0:w=iw:h=ih:c=red:t=fill:enable='gte(t,3.5)*lt(t,4)'",
      "drawbox=x=0:y=0:w=iw:h=ih*0.25:c=green:t=fill:enable='gte(t,5.5)*lt(t,5.8)'",
      "drawbox=x=0:y=0:w=iw:h=ih:c=blue:t=fill:enable='gte(t,33)*lt(t,33.5)'"
    ].join(","),
    "-c:v", "libx264", "-threads:v", "2", "-preset", "ultrafast", "-g", "4",
    ...(includeAudio ? ["-c:a", "flac"] : ["-an"]), path
  ]);
}

export function createTimedClipAudio(path: string): void {
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", audio, "-c:a", "flac", path]);
}

export function pickFrameColor(path: string, seconds: number): number[] {
  const bytes = execFileSync("ffmpeg", ["-v", "error", "-threads", "2", "-ss", String(seconds), "-i", path,
    "-frames:v", "1", "-an", "-vf", "crop=16:16:0:0,scale=1:1,format=rgb24",
    "-c:v", "rawvideo", "-threads:v", "1", "-f", "rawvideo", "pipe:1"]);
  return Array.from(bytes);
}

export function audioPeak(path: string, seconds: number): number {
  const bytes = execFileSync("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", path, "-t", "0.08",
    "-vn", "-ar", "8000", "-ac", "1", "-f", "s16le", "pipe:1"]);
  let peak = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
  return peak;
}
