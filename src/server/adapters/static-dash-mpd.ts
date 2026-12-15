interface ByteRange {
  offset: number;
  length: number;
}

export type DashTrackAccess =
  | {
      kind: "segment_base";
      mediaUrl: string;
      initialization: ByteRange;
      index: ByteRange;
      indexKind: "sidx" | "webm_cues";
    }
  | {
      kind: "segment_template";
      initializationUrl: string;
      segments: readonly { startSec: number; endSec: number; url: string }[];
    };

export interface DashRepresentation {
  id: string;
  kind: "video" | "audio";
  inputFormat: "mov" | "matroska";
  bandwidth: number;
  codec: string;
  language?: string;
  width?: number;
  height?: number;
  access: DashTrackAccess;
}

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const maxXml = 1024 * 1024;
const maxXmlNodes = 4096;
const maxTracks = 96;
const maxTrackSegments = 4096;
const maxAllSegments = 24576;
const clockTolerance = 0.000_001;

function bad(message: string): never {
  throw new Error("Invalid or unsupported DASH MPD: " + message);
}

function decodeXml(text: string): string {
  if (/&(?!amp;|quot;|apos;|lt;|gt;)/u.test(text)) bad("unsupported entity");
  return text.replace(/&(amp|quot|apos|lt|gt);/gu, (_entity, name: string) =>
    ({ amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" })[name] ?? bad("unsupported entity"));
}

/** Deliberately a subset parser: finite document, no DTD, no entity
 * expansion except predefined escapes, no instructions, no remote XML. */
function readXml(xml: string): XmlNode {
  if (Buffer.byteLength(xml) > maxXml || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(xml)) bad("unsafe XML size or controls");
  const input = xml.trim().replace(/^<\?xml\s+[^?]{1,200}\?>\s*/u, "");
  const top: XmlNode = { name: "", attrs: {}, text: "", children: [] };
  const stack = [top];
  let nodes = 0;
  for (let i = 0; i < input.length;) {
    const parent = stack.at(-1)!;
    if (input[i] !== "<") {
      const next = input.indexOf("<", i);
      const end = next === -1 ? input.length : next;
      const value = decodeXml(input.slice(i, end));
      if (!parent.name && value.trim()) bad("text outside XML root");
      parent.text += value;
      i = end;
      continue;
    }
    if (input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      if (end === -1 || input.slice(i + 4, end).includes("--")) bad("malformed comment");
      i = end + 3;
      continue;
    }
    const end = input.indexOf(">", i + 1);
    if (end === -1) bad("incomplete XML tag");
    const tag = input.slice(i + 1, end);
    i = end + 1;
    if (tag.startsWith("/")) {
      if (parent === top || tag.slice(1).trimEnd() !== parent.name) bad("mismatched XML tag");
      stack.pop();
      continue;
    }
    const selfClosing = tag.endsWith("/");
    const inner = selfClosing ? tag.slice(0, -1) : tag;
    const name = /^[A-Za-z_][\w.-]*(?=\s|$)/u.exec(inner)?.[0];
    if (!name || ["ContentProtection", "Location", "PatchLocation", "UTCTiming", "EssentialProperty"].includes(name) ||
        ++nodes > maxXmlNodes || stack.length > 10) bad("unsafe or unsupported XML element");
    const attrs: Record<string, string> = Object.create(null);
    const attr = /\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/guy;
    attr.lastIndex = name.length;
    let cursor = name.length;
    let match: RegExpExecArray | null;
    while ((match = attr.exec(inner))) {
      const key = match[1]!;
      if (key in attrs || (key.includes(":") && !key.startsWith("xmlns:") &&
        !["xsi:schemaLocation", "xml:lang"].includes(key)) || (key === "xmlns" && parent !== top)) {
        bad("duplicate attribute, XLink, or changed namespace");
      }
      attrs[key] = decodeXml(match[2] ?? match[3] ?? "");
      cursor = attr.lastIndex;
    }
    if (inner.slice(cursor).trim()) bad("malformed XML attribute");
    const node = { name, attrs, children: [], text: "" };
    parent.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1 || top.children.length !== 1) return bad("incomplete XML document");
  return top.children[0]!;
}

function child(node: XmlNode, name: string): XmlNode | undefined {
  const matches = node.children.filter(item => item.name === name);
  if (matches.length > 1) bad("ambiguous " + name);
  return matches[0];
}

function uint(value: string | undefined, description: string, min = 0): number {
  if (value === undefined || !/^\d{1,16}$/u.test(value) ||
      !Number.isSafeInteger(Number(value)) || Number(value) < min) return bad("invalid " + description);
  return Number(value);
}

function duration(value: string): number {
  const found = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/u.exec(value);
  if (!found || !found.slice(1).some(Boolean)) return bad("unsupported period clock");
  const seconds = Number(found[1] ?? 0) * 3600 + Number(found[2] ?? 0) * 60 + Number(found[3] ?? 0);
  if (!Number.isFinite(seconds) || seconds > 86400) return bad("out-of-range duration");
  return seconds;
}

function uri(value: string, base?: URL): URL {
  // No credentials, fragments, protocol downgrades, scheme-relative aliases,
  // or escaped path separators interpreted differently by browser and worker.
  if (!value || /[\u0000-\u0020\\]|^\/\//u.test(value) || /%2f|%5c/iu.test(value.split("?", 1)[0]!)) return bad("unsafe URL");
  try {
    const resolved = new URL(value, base);
    if (resolved.protocol === "https:" && !resolved.username && !resolved.password && !resolved.hash) return resolved;
  } catch { /* typed failure below */ }
  return bad("unsafe URL");
}

function inheritedBase(parent: URL, node: XmlNode): URL {
  const link = child(node, "BaseURL");
  if (!link) return parent;
  if (link.children.length > 0) return bad("invalid BaseURL");
  return uri(link.text.trim(), parent);
}

function byteRange(value: string | undefined, limit: number): ByteRange {
  const pieces = /^(\d+)-(\d+)$/u.exec(value ?? "");
  if (!pieces) return bad("missing exact byte range");
  const offset = uint(pieces[1], "range offset");
  const end = uint(pieces[2], "range end");
  if (end < offset || end >= Number.MAX_SAFE_INTEGER || end - offset + 1 > limit) return bad("oversized or inverted range");
  return { offset, length: end - offset + 1 };
}

function expandTemplate(pattern: string, values: Record<string, string | number>): string {
  let cursor = 0;
  let expanded = "";
  const token = /\$(RepresentationID|Bandwidth|Number|Time)(?:%0([1-9]\d?)d)?\$/gu;
  for (const match of pattern.matchAll(token)) {
    const before = pattern.slice(cursor, match.index);
    if (before.includes("$")) return bad("unknown template token");
    const value = values[match[1]!];
    const width = Number(match[2] ?? 0);
    if (value === undefined || width > 12 || (width > 0 && typeof value !== "number")) return bad("invalid template token");
    expanded += before + String(value).padStart(width, "0");
    cursor = match.index + match[0].length;
  }
  const remaining = pattern.slice(cursor);
  if (remaining.includes("$")) return bad("unknown template token");
  return expanded + remaining;
}

function inheritedChild(levels: readonly XmlNode[], name: string): XmlNode | undefined {
  let result: XmlNode | undefined;
  for (const level of levels) result = child(level, name) ?? result;
  return result;
}

function segmentMode(ancestors: readonly XmlNode[]): XmlNode[] {
  const modes: XmlNode[] = [];
  for (const ancestor of ancestors) {
    const found = ancestor.children.filter(x => ["SegmentBase", "SegmentTemplate", "SegmentList"].includes(x.name));
    if (found.length > 1 || found[0]?.name === "SegmentList" ||
        (modes.length && found.length && modes[0]?.name !== found[0]?.name)) bad("ambiguous or unsupported segment addressing");
    if (found[0]) modes.push(found[0]);
  }
  return modes;
}

type AuthorizeUrl = (ref: string, base: URL) => string;

function resolveTrackAccess(
  chain: readonly XmlNode[], base: URL, baseWasSpecified: boolean, id: string, bandwidth: number,
  periodDuration: number, inputFormat: "mov" | "matroska", authorizeUrl: AuthorizeUrl, countSegment: () => void
): DashTrackAccess {
  const segmentNodes = segmentMode(chain);
  const mode = segmentNodes[0]?.name;
  const settings = Object.assign(Object.create(null), ...segmentNodes.map(node => node.attrs)) as Record<string, string>;
  if (mode === "SegmentBase") {
    if (!baseWasSpecified || (settings.indexRangeExact !== undefined && !["true", "1"].includes(settings.indexRangeExact)) || (settings.presentationTimeOffset !== undefined &&
        uint(settings.presentationTimeOffset, "presentation time offset") !== 0)) return bad("ambiguous SegmentBase clock or index");
    const mediaUrl = authorizeUrl(base.href, base);
    const init = inheritedChild(segmentNodes, "Initialization");
    const repIndex = inheritedChild(segmentNodes, "RepresentationIndex");
    if ((init?.attrs.sourceURL && authorizeUrl(init.attrs.sourceURL, base) !== mediaUrl) ||
        (repIndex?.attrs.sourceURL && authorizeUrl(repIndex.attrs.sourceURL, base) !== mediaUrl)) return bad("split index or initialization object");
    const initialization = byteRange(init?.attrs.range, 1024 * 1024);
    const index = byteRange(repIndex?.attrs.range ?? settings.indexRange, 64 * 1024);
    if (repIndex?.attrs.range && settings.indexRange) {
      const alternate = byteRange(settings.indexRange, 64 * 1024);
      if (alternate.offset !== index.offset || alternate.length !== index.length) return bad("ambiguous index");
    }
    if (initialization.offset + initialization.length > index.offset) return bad("overlapping init and index");
    return { kind: "segment_base", mediaUrl, initialization, index, indexKind: inputFormat === "mov" ? "sidx" : "webm_cues" };
  }
  if (mode !== "SegmentTemplate") return bad("missing supported segment addressing");
  const timeline = inheritedChild(segmentNodes, "SegmentTimeline");
  if (!timeline || !settings.media || !settings.initialization || settings.duration !== undefined ||
      timeline.children.some(node => node.name !== "S" || node.children.length > 0 || node.text.trim())) return bad("missing explicit, finite segment timeline");
  const timeScale = uint(settings.timescale ?? "1", "timescale", 1);
  const presentationOffset = uint(settings.presentationTimeOffset ?? "0", "presentation time offset");
  let number = uint(settings.startNumber ?? "1", "start number");
  let next = presentationOffset;
  const values = { RepresentationID: id, Bandwidth: bandwidth };
  const initializationUrl = authorizeUrl(expandTemplate(settings.initialization, values), base);
  const segments: Array<{ startSec: number; endSec: number; url: string }> = [];
  const seen = new Set([initializationUrl]);
  for (const { attrs } of timeline.children) {
    const start = attrs.t === undefined ? next : uint(attrs.t, "timeline start");
    const length = uint(attrs.d, "segment duration", 1);
    const count = uint(attrs.r ?? "0", "segment repeat") + 1;
    if (start !== next || count > maxTrackSegments - segments.length ||
        count > Math.floor((Number.MAX_SAFE_INTEGER - next) / length)) return bad("gap, overlap, or excessive repeat in timeline");
    for (let i = 0; i < count; i++) {
      countSegment();
      if (!Number.isSafeInteger(number)) return bad("unsafe segment number");
      const url = authorizeUrl(expandTemplate(settings.media, { ...values, Number: number++, Time: next }), base);
      if (seen.has(url)) return bad("duplicated segment URL without a range");
      seen.add(url);
      const startSec = (next - presentationOffset) / timeScale;
      next += length;
      const endSec = (next - presentationOffset) / timeScale;
      if (endSec <= startSec || endSec > periodDuration + clockTolerance) return bad("segment exceeds period timeline");
      segments.push({ url, startSec, endSec });
    }
  }
  if (!segments.length || Math.abs(segments.at(-1)!.endSec - periodDuration) > clockTolerance) {
    return bad("segment timeline does not cover the period");
  }
  return { kind: "segment_template", initializationUrl, segments };
}

/**
 * Resolve addresses from a bounded, static single-period MPD. This only
 * derives metadata; it neither fetches bytes nor proves codec, access points,
 * immutable content, or sync. Supply an explicit immutable-URL policy,
 * validate each actual HTTP response without redirects, and retain downstream
 * origin permissions, byte budgets and offline FFmpeg timeline verification.
 */
export function parseStaticDashMpd(xml: string, options: {
  manifestUrl: string;
  allowImmutableUrl(url: URL): boolean;
}): { durationSec: number; representations: readonly DashRepresentation[] } {
  const manifestUrl = uri(options.manifestUrl);
  const authorizeUrl: AuthorizeUrl = (ref, base) => {
    const resolved = uri(ref, base);
    if (!options.allowImmutableUrl(new URL(resolved.href))) return bad("origin or immutable object not approved");
    return resolved.href;
  };
  authorizeUrl(manifestUrl.href, manifestUrl);

  const document = readXml(xml);
  if (document.name !== "MPD" || document.attrs.xmlns !== "urn:mpeg:dash:schema:mpd:2011" ||
      (document.attrs.type !== undefined && document.attrs.type !== "static")) return bad("not a static MPEG-DASH document");
  const period = child(document, "Period");
  if (!period || (period.attrs.start !== undefined && duration(period.attrs.start) !== 0)) {
    return bad("expected a single period at time zero");
  }
  const globalDuration = document.attrs.mediaPresentationDuration && duration(document.attrs.mediaPresentationDuration);
  const localDuration = period.attrs.duration && duration(period.attrs.duration);
  const durationSec = localDuration || globalDuration;
  if (!durationSec || (globalDuration && localDuration && Math.abs(globalDuration - localDuration) > clockTolerance)) {
    return bad("missing or conflicting period duration");
  }
  const periodBase = inheritedBase(inheritedBase(manifestUrl, document), period);
  let allSegments = 0;
  const representations: DashRepresentation[] = [];
  const ids = new Set<string>();
  for (const adaptation of period.children.filter(node => node.name === "AdaptationSet")) {
    const adaptationBase = inheritedBase(periodBase, adaptation);
    for (const track of adaptation.children.filter(node => node.name === "Representation")) {
      const mime = track.attrs.mimeType ?? adaptation.attrs.mimeType;
      const declared = track.attrs.contentType ?? adaptation.attrs.contentType;
      const detected = /^(video|audio)\/(mp4|webm)$/u.exec(mime ?? "");
      if (!detected) {
        if (declared === "video" || declared === "audio") return bad("unsupported media MIME type");
        continue;
      }
      const kind = detected[1] === "video" ? "video" : "audio";
      if (declared && declared !== kind) return bad("ambiguous representation track kind");
      const inputFormat = detected[2] === "mp4" ? "mov" : "matroska";
      const id = track.attrs.id;
      const codec = track.attrs.codecs ?? adaptation.attrs.codecs;
      if (!id || !/^[\w.-]{1,128}$/u.test(id) || ids.has(id) || !codec || !/^[\w.-]{1,128}$/u.test(codec) ||
          representations.length >= maxTracks) return bad("ambiguous or invalid representation");
      ids.add(id);
      const bandwidth = uint(track.attrs.bandwidth, "bandwidth", 1);
      const ancestors = [document, period, adaptation, track];
      const trackBase = inheritedBase(adaptationBase, track);
      const access = resolveTrackAccess(ancestors, trackBase, ancestors.some(node => !!child(node, "BaseURL")),
        id, bandwidth, durationSec, inputFormat, authorizeUrl, () => {
          if (++allSegments > maxAllSegments) bad("manifest segment count limit");
        });
      representations.push({
        id, codec, kind, inputFormat, bandwidth, language: track.attrs.lang ?? adaptation.attrs.lang,
        ...(kind === "video" ? {
          width: uint(track.attrs.width ?? adaptation.attrs.width, "video width", 1),
          height: uint(track.attrs.height ?? adaptation.attrs.height, "video height", 1)
        } : {}), access
      });
    }
  }
  if (!representations.length) return bad("no supported representations");
  return { durationSec, representations };
}
