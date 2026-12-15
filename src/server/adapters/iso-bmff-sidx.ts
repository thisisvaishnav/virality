const maxIndexBytes = 64 * 1024;
const maxReferenceCount = 4096;
const maxInitializationBytes = 1024 * 1024;
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);

interface ByteRange {
  offset: number;
  length: number;
}

export interface Mp4SidxReference extends ByteRange {
  startUnits: number;
  endUnits: number;
  randomAccess: boolean;
}

export interface Mp4SidxIndex {
  indexOffset: number;
  objectLength: number;
  referenceId: number;
  timeScale: number;
  references: readonly Mp4SidxReference[];
}

export interface Mp4SidxWindow {
  /** Times are in the index presentation clock, not a newly muxed file's clock. */
  startSec: number;
  endSec: number;
  initialization: ByteRange;
  media: ByteRange;
  totalBytes: number;
}

interface Box {
  type: string;
  payload: number;
  end: number;
}

function readBox(view: DataView, offset: number, limit: number): Box {
  if (limit - offset < 8) throw new Error("Incomplete MP4 box.");
  const size = view.getUint32(offset);
  const payload = offset + (size === 1 ? 16 : 8);
  if (limit < payload || size === 0) throw new Error("Unbounded MP4 box.");
  const length = size === 1 ? view.getBigUint64(offset + 8) : BigInt(size);
  if (length < BigInt(payload - offset) || length > BigInt(limit - offset)) {
    throw new Error("MP4 box size exceeds available bytes.");
  }
  const type = String.fromCharCode(...[4, 5, 6, 7].map(i => view.getUint8(offset + i)));
  return { type, payload, end: offset + Number(length) };
}

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Parse a bounded HTTP index range whose absolute position and object length
 * the caller already verified. Only a single finite SIDX box with direct
 * references is supported. Offsets are absolute; unsafe 64-bit values fail
 * closed rather than rounding. Parsing makes no network requests.
 */
export function parseMp4Sidx(data: Uint8Array, indexOffset: number, objectLength: number): Mp4SidxIndex {
  const bad = (detail: string) => new Error(`Invalid MP4 SIDX: ${detail}.`);
  if (data.byteLength > maxIndexBytes || !Number.isSafeInteger(indexOffset) || indexOffset < 0 ||
      !Number.isSafeInteger(objectLength) || data.byteLength > objectLength - indexOffset) {
    throw bad("out-of-bounds index range");
  }
  const view = viewOf(data);
  let box: Box;
  try {
    box = readBox(view, 0, data.byteLength);
  } catch {
    throw bad("truncated or unbounded box");
  }
  if (box.type !== "sidx" || box.end !== data.byteLength || box.end - box.payload < 24) {
    throw bad("expected a complete, single SIDX box");
  }
  const versionAndFlags = view.getUint32(box.payload);
  const version = versionAndFlags >>> 24;
  if ((version !== 0 && version !== 1) || (versionAndFlags & 0x00ff_ffff) !== 0 ||
      box.end - box.payload < (version === 1 ? 32 : 24)) {
    throw bad("unsupported version or flags");
  }

  const referenceId = view.getUint32(box.payload + 4);
  const timeScale = view.getUint32(box.payload + 8);
  let p = box.payload + 12;
  const timeFieldBytes = version === 1 ? 8 : 4;
  const timeField = (offset: number) => version === 1
    ? view.getBigUint64(offset) : BigInt(view.getUint32(offset));
  let startUnits = timeField(p);
  // first_offset is measured from the end of the SIDX box, not its start
  // or the location of the first reference record.
  let offset = BigInt(indexOffset + box.end) + timeField(p + timeFieldBytes);
  p += 2 * timeFieldBytes;
  const count = view.getUint16(p + 2);
  if (!timeScale || view.getUint16(p) !== 0 || count < 1 || count > maxReferenceCount ||
      p + 4 + count * 12 !== box.end) {
    throw bad("invalid timescale or reference table");
  }
  p += 4;
  const references: Mp4SidxReference[] = [];
  for (let i = 0; i < count; i++, p += 12) {
    const typeAndLength = view.getUint32(p);
    if (typeAndLength >>> 31) throw bad("nested references are unsupported");
    const length = typeAndLength & 0x7fff_ffff;
    const duration = view.getUint32(p + 4);
    const sap = view.getUint32(p + 8);
    const startsWithSap = (sap >>> 31) === 1;
    const sapType = (sap >>> 28) & 7;
    const sapDelta = sap & 0x0fff_ffff;
    const endUnits = startUnits + BigInt(duration);
    const byteEnd = offset + BigInt(length);
    if (length === 0 || duration === 0 || sapType === 7 ||
        sapDelta >= duration ||
        endUnits > maxSafe || byteEnd > BigInt(objectLength)) {
      throw bad("invalid size, timestamp, or access point");
    }
    references.push({
      offset: Number(offset), length, startUnits: Number(startUnits), endUnits: Number(endUnits),
      randomAccess: startsWithSap && (sapType === 1 || sapType === 2) && sapDelta === 0
    });
    startUnits = endUnits;
    offset = byteEnd;
  }
  return { indexOffset, objectLength, referenceId, timeScale, references };
}

/**
 * Select contiguous complete references covering a half-open time window.
 * Input and output times use the index's presentation timeline. The caller
 * must separately prove its mapping to the original source clock, align
 * audio/video, and locally validate the reconstructed media after fetching.
 * No bytes before a verified random-access point are planned as media.
 */
export function selectMp4SidxWindow(index: Mp4SidxIndex, input: {
  initialization: ByteRange;
  startSec: number;
  endSec: number;
  maxInputBytes: number;
  maxPrerollSec: number;
  maxPostrollSec: number;
  maxWindowSeconds: number;
}): Mp4SidxWindow | null {
  const { initialization, startSec, endSec, maxInputBytes, maxPrerollSec, maxPostrollSec, maxWindowSeconds } = input;
  if (!Number.isSafeInteger(initialization.offset) || initialization.offset < 0 ||
      !Number.isSafeInteger(initialization.length) || initialization.length <= 0 ||
      initialization.length > maxInitializationBytes || initialization.offset > index.indexOffset - initialization.length ||
      !Number.isSafeInteger(maxInputBytes) || maxInputBytes <= initialization.length ||
      ![startSec, endSec, maxPrerollSec, maxPostrollSec, maxWindowSeconds].every(Number.isFinite) ||
      startSec < 0 || endSec <= startSec || maxPrerollSec < 0 || maxPostrollSec < 0 || maxWindowSeconds <= 0) return null;

  const { references, timeScale } = index;
  const start = references.findIndex(ref => ref.startUnits / timeScale <= startSec && ref.endUnits / timeScale > startSec);
  if (start < 0) return null;
  let firstIndex = start;
  while (firstIndex >= 0 && !references[firstIndex]!.randomAccess) firstIndex--;
  const lastIndex = references.findIndex(ref => ref.endUnits / timeScale >= endSec);
  if (firstIndex < 0 || lastIndex < start ||
      (firstIndex === 0 && lastIndex === references.length - 1)) return null;
  const first = references[firstIndex]!;
  const last = references[lastIndex]!;
  const windowStart = first.startUnits / timeScale;
  const windowEnd = last.endUnits / timeScale;
  const length = last.offset + last.length - first.offset;
  if (startSec - windowStart > maxPrerollSec || windowEnd - endSec > maxPostrollSec ||
      windowEnd - windowStart > maxWindowSeconds || length > maxInputBytes - initialization.length) return null;

  return {
    startSec: windowStart, endSec: windowEnd,
    initialization: { ...initialization }, media: { offset: first.offset, length },
    totalBytes: initialization.length + length
  };
}

/**
 * Check outer init structure only, not sample tables, timestamp mapping, or
 * codec validity. Accept one fragmented track and reject media payload boxes
 * packed into the purported initialization range.
 */
export function verifyMp4Initialization(data: Uint8Array): boolean {
  if (!data.byteLength || data.byteLength > maxInitializationBytes) return false;
  const view = viewOf(data);
  let fileTypeSeen = false;
  let movieSeen = false;
  try {
    for (let p = 0; p < data.byteLength;) {
      const box = readBox(view, p, data.byteLength);
      p = box.end;
      if (["free", "skip", "wide"].includes(box.type)) continue;
      if (box.type === "ftyp" && !fileTypeSeen && !movieSeen && box.end - box.payload >= 8) {
        fileTypeSeen = true;
      } else if (box.type === "moov" && fileTypeSeen && !movieSeen) {
        let tracks = 0;
        let extensions = 0;
        for (let q = box.payload; q < box.end;) {
          const child = readBox(view, q, box.end);
          q = child.end;
          if (child.type === "trak") tracks++;
          if (child.type === "mvex") extensions++;
          if (["mdat", "moof", "sidx", "moov", "ftyp"].includes(child.type)) return false;
        }
        if (tracks !== 1 || extensions !== 1) return false;
        movieSeen = true;
      } else return false;
    }
  } catch {
    return false;
  }
  return fileTypeSeen && movieSeen;
}
