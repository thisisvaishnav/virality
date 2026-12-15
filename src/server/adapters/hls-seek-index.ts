import type { MediaPart, TrackRange } from "./node-youtube-segment.js";

type ObjectSpan = { url: string; offset?: number; length?: number };
type Segment = ObjectSpan & { startSec: number; endSec: number };
export type IndexedMediaTimeline = { initialization: ObjectSpan; segments: readonly Segment[]; durationSec: number };
const maxManifestBytes = 1024 * 1024;
const maxSegments = 7200;
const maxSelectedParts = 24;
const maxMediaWindowSec = 180;

function fail(reason: string): never { throw new Error("Unsupported HLS index: " + reason); }

function byteRange(value: string, implicit?: number) {
  const match = /^(\d+)(?:@(\d+))?$/u.exec(value.trim());
  if (!match) return fail("invalid byte range");
  const length = Number(match[1]);
  const offset = match[2] === undefined ? implicit : Number(match[2]);
  if (offset === undefined || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
      length <= 0 || !Number.isSafeInteger(offset + length)) return fail("unverifiable byte range");
  return { offset, length };
}

/** A deliberately narrow VOD fMP4 profile. No master playlists or key fetches. */
export function parseVodHlsIndex(text: string, playlist: URL, allowOrigin: (url: URL) => boolean,
  independentFromMaster = false): IndexedMediaTimeline {
  if (Buffer.byteLength(text) > maxManifestBytes) return fail("manifest too large");
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U" || lines.at(-1) !== "#EXT-X-ENDLIST") return fail("expected a closed VOD media playlist");
  if (!independentFromMaster && !lines.includes("#EXT-X-INDEPENDENT-SEGMENTS")) return fail("unverified keyframe boundaries");
  const locate = (value: string) => {
    const url = new URL(value, playlist);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || !allowOrigin(url)) {
      return fail("unapproved segment URL");
    }
    return url.href;
  };
  locate(playlist.href);
  let initialization: ObjectSpan | undefined;
  const segments: Segment[] = [];
  let durationSec = 0;
  let lengthSec: number | undefined;
  let range: string | undefined;
  for (const line of lines.slice(1, -1)) {
    if (line.startsWith("#EXT-X-KEY:") && line !== "#EXT-X-KEY:METHOD=NONE") return fail("encrypted media");
    if (/^#EXT-X-(?:DISCONTINUITY|GAP|SKIP|PART|PRELOAD-HINT|STREAM-INF|I-FRAMES-ONLY|DEFINE)(?:[-:]|$)/u.test(line)) {
      return fail("unsupported timeline or variables");
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      if (initialization || segments.length || lengthSec !== undefined) return fail("unsupported change of initialization");
      const attributes = /^URI="([^"]+)"(?:,BYTERANGE="([^"]+)")?$/u.exec(line.slice("#EXT-X-MAP:".length));
      if (!attributes) return fail("unknown initialization format");
      initialization = { url: locate(attributes[1]!), ...(attributes[2] ? byteRange(attributes[2]) : {}) };
    } else if (line.startsWith("#EXTINF:")) {
      if (lengthSec !== undefined) return fail("missing segment URI");
      const seconds = /^#EXTINF:(\d+(?:\.\d+)?),/u.exec(line);
      lengthSec = seconds ? Number(seconds[1]) : NaN;
      if (!Number.isFinite(lengthSec) || lengthSec <= 0 || lengthSec > 30) return fail("invalid segment duration");
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      if (range !== undefined || lengthSec === undefined) return fail("dangling byte range");
      range = line.slice("#EXT-X-BYTERANGE:".length);
    } else if (!line.startsWith("#")) {
      if (!initialization || lengthSec === undefined || segments.length >= maxSegments) return fail("incomplete or oversized timeline");
      const url = locate(line);
      const last = segments.at(-1);
      const implicit = last?.url === url && last.offset !== undefined && last.length !== undefined
        ? last.offset + last.length : undefined;
      const endSec = durationSec + lengthSec;
      if (endSec > 24 * 3600) return fail("timeline exceeds one day");
      segments.push({ url, startSec: durationSec, endSec, ...(range ? byteRange(range, implicit) : {}) });
      lengthSec = undefined;
      range = undefined;
      durationSec = endSec;
    } else if (line === "#EXT-X-ENDLIST") {
      return fail("trailing playlist data");
    }
  }
  if (!initialization || !segments.length || lengthSec !== undefined || range !== undefined) return fail("incomplete timeline");
  return { initialization, segments, durationSec };
}

/** HEAD only selected objects, bounded three at a time; actual bodies go through the existing shared meter. */
export async function resolveHlsVideoWindow(index: IndexedMediaTimeline, request: { startSec: number; endSec: number },
  objectSize: (url: URL) => Promise<number>): Promise<{ startSec: number; endSec: number; range: TrackRange }> {
  const { startSec, endSec } = request;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec ||
      endSec > index.durationSec || endSec - startSec > maxMediaWindowSec) return fail("selection is outside the indexed timeline");
  const selected = index.segments.filter(segment => segment.endSec > startSec && segment.startSec < endSec);
  const first = selected[0]!;
  const last = selected.at(-1)!;
  if (selected.length === index.segments.length) return fail("selection includes the entire source");
  if (selected.length + 1 > maxSelectedParts || last.endSec - first.startSec > maxMediaWindowSec) return fail("window exceeds segment budget");
  const spans = [index.initialization, ...selected];
  const sizes = new Map<string, number>();
  const unique = [...new Set(spans.map(part => part.url))];
  for (let i = 0; i < unique.length; i += 3) await Promise.all(unique.slice(i, i + 3).map(async url => {
    const bytes = await objectSize(new URL(url));
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return fail("missing exact object size");
    sizes.set(url, bytes);
  }));
  const parts: MediaPart[] = spans.map(span => {
    const objectLength = sizes.get(span.url)!;
    if (span.offset === undefined || span.length === undefined) {
      return { url: span.url, offset: 0, length: objectLength, objectLength, wholeSegment: true };
    }
    if (span.offset + span.length > objectLength) return fail("range exceeds object");
    return { url: span.url, offset: span.offset, length: span.length, objectLength };
  });
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  if (!Number.isSafeInteger(length)) return fail("invalid total size");
  return {
    startSec: first.startSec, endSec: last.endSec,
    range: { url: index.initialization.url, offset: 0, length, objectLength: length,
      inputFormat: "mov", timelineStartSec: first.startSec, parts }
  };
}
