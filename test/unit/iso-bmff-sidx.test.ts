import { describe, expect, it } from "vitest";
import { parseMp4Sidx, selectMp4SidxWindow, verifyMp4Initialization } from "../../src/server/adapters/iso-bmff-sidx.js";

type Ref = { length: number; duration: number; sap?: number; nested?: boolean };
function sidx(
  refs: readonly Ref[],
  settings: { version?: number; timeScale?: number; earliest?: bigint; firstOffset?: bigint; extended?: boolean } = {}
): Buffer {
  const { version = 0, timeScale = 1000, earliest = 0n, firstOffset = 0n, extended = false } = settings;
  const header = extended ? 16 : 8;
  const size = header + 16 + (version === 1 ? 16 : 8) + refs.length * 12;
  const box = Buffer.alloc(size);
  box.writeUInt32BE(extended ? 1 : size);
  box.write("sidx", 4);
  if (extended) box.writeBigUInt64BE(BigInt(size), 8);
  box.writeUInt8(version, header);
  box.writeUInt32BE(42, header + 4);
  box.writeUInt32BE(timeScale, header + 8);
  let p = header + 12;
  if (version === 1) {
    box.writeBigUInt64BE(earliest, p);
    box.writeBigUInt64BE(firstOffset, p + 8);
    p += 16;
  } else {
    box.writeUInt32BE(Number(earliest), p);
    box.writeUInt32BE(Number(firstOffset), p + 4);
    p += 8;
  }
  box.writeUInt16BE(refs.length, p + 2);
  p += 4;
  for (const ref of refs) {
    box.writeUInt32BE(ref.length + (ref.nested ? 0x8000_0000 : 0), p);
    box.writeUInt32BE(ref.duration, p + 4);
    box.writeUInt32BE(ref.sap ?? 0x9000_0000, p + 8);
    p += 12;
  }
  return box;
}
const safeRef = { length: 300, duration: 5000 };
const options = {
  initialization: { offset: 0, length: 200 }, maxInputBytes: 1800,
  startSec: 11, endSec: 14, maxPrerollSec: 3, maxPostrollSec: 3, maxWindowSeconds: 12
};
describe("strict MP4 SIDX", () => {
  it("finds a late independent range without the preceding media", () => {
    const data = sidx(Array.from({ length: 10 }, () => safeRef), { firstOffset: 20n });
    const index = parseMp4Sidx(data, 200, 5000);
    expect(selectMp4SidxWindow(index, options)).toEqual({
      startSec: 10, endSec: 15, initialization: { offset: 0, length: 200 },
      media: { offset: 200 + data.length + 20 + 600, length: 300 }, totalBytes: 500
    });
  });
  it("v1 and extended sized box use 64-bit absolute offsets safely", () => {
    const data = sidx([safeRef], { version: 1, firstOffset: 0x1_0000_0010n, earliest: 0x1_0000_03e8n, extended: true });
    const index = parseMp4Sidx(data, 200, 0x1_0000_1000);
    expect(index).toMatchObject({
      timeScale: 1000, referenceId: 42, indexOffset: 200,
      references: [{
        offset: 0x1_0000_0010 + 200 + data.length, length: 300,
        startUnits: 0x1_0000_03e8, endUnits: 0x1_0000_03e8 + 5000, randomAccess: true
      }]
    });
  });
  it("selects enough exact adjacent references for a non-SAP segment but refuses a distant anchor", () => {
    const box = sidx([safeRef, { ...safeRef, sap: 0 }, safeRef]);
    const index = parseMp4Sidx(box, 200, 1100 + box.length);
    expect(selectMp4SidxWindow(index, {
      ...options, startSec: 7, endSec: 7.25, maxPrerollSec: 7
    })).toMatchObject({ startSec: 0, endSec: 10, media: { length: 600 } });
    expect(selectMp4SidxWindow(index, { ...options, startSec: 7, endSec: 7.25 })).toBeNull();
  });
  it("treats equal time boundaries as half-open and validates all budgets", () => {
    const box = sidx([safeRef, safeRef, safeRef]);
    const index = parseMp4Sidx(box, 200, 1500);
    const boundary = { ...options, startSec: 5, endSec: 10 };
    expect(selectMp4SidxWindow(index, boundary)).toMatchObject({
      startSec: 5, endSec: 10, media: { offset: 500 + box.length, length: 300 }
    });
    expect(selectMp4SidxWindow(index, { ...boundary, maxInputBytes: 499 })).toBeNull();
    expect(selectMp4SidxWindow(index, { ...boundary, maxWindowSeconds: 4 })).toBeNull();
    expect(selectMp4SidxWindow(index, { ...boundary, endSec: 11 })).toBeNull();
    expect(selectMp4SidxWindow(index, { ...boundary, initialization: { offset: 0, length: 201 } })).toBeNull();
    expect(selectMp4SidxWindow(index, { ...boundary, endSec: 16 })).toBeNull();
    expect(selectMp4SidxWindow(index, { ...boundary, startSec: Number.NaN })).toBeNull();
  });
  it("parses FFmpeg's unspecified type-zero SAP without trusting it as random access", () => {
    const box = sidx(Array.from({ length: 3 }, () => ({ ...safeRef, sap: 0x8000_0000 })));
    const index = parseMp4Sidx(box, 200, 2000);
    expect(index.references.map(ref => ref.randomAccess)).toEqual([false, false, false]);
    expect(selectMp4SidxWindow(index, { ...options, startSec: 5, endSec: 9 })).toBeNull();
  });
  it("rejects the entire known indexed media, even if there are extra bytes in the object", () => {
    const index = parseMp4Sidx(sidx([safeRef, safeRef]), 200, 2000);
    expect(selectMp4SidxWindow(index, { ...options, startSec: 0, endSec: 10 })).toBeNull();
  });
  for (const [name, data, length] of [
    ["unknown version", sidx([safeRef], { version: 2 }), 5000],
    ["zero timescale", sidx([safeRef], { timeScale: 0 }), 5000],
    ["indirect reference", sidx([{ ...safeRef, nested: true }]), 5000],
    ["zero reference size", sidx([{ ...safeRef, length: 0 }]), 5000],
    ["zero duration", sidx([{ ...safeRef, duration: 0 }]), 5000],
    ["zero references", sidx([]), 5000],
    ["invalid SAP type", sidx([{ ...safeRef, sap: 0xf000_0000 }]), 5000],
    ["unsafe 64-bit time", sidx([safeRef], { version: 1, earliest: 0x20_0000_0000_0000n }), 5000],
    ["offset beyond object", sidx([safeRef], { version: 1, firstOffset: 0x1_0000_0000n }), 5000],
    ["range extending past object", sidx([safeRef]), 400],
    ["truncated index", sidx([safeRef]).subarray(0, -1), 5000],
    ["unexpected trailing data", Buffer.concat([sidx([safeRef]), Buffer.of(0)]), 5000]
  ] as const) {
    it(`rejects ${name}`, () => {
      expect(() => parseMp4Sidx(data, 200, length)).toThrow(/MP4 SIDX/);
    });
  }
});

describe("MP4 track initialization checks", () => {
  function box(type: string, payload: Uint8Array): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.length);
    header.write(type, 4);
    return Buffer.concat([header, payload]);
  }
  const ftyp = box("ftyp", Buffer.from("iso6\0\0\0\0", "binary"));
  const fragmented = box("moov", Buffer.concat([box("trak", Buffer.alloc(0)), box("mvex", Buffer.alloc(0))]));
  it("accepts only complete initialization boxes for a single fragmented track", () => {
    expect(verifyMp4Initialization(Buffer.concat([ftyp, fragmented]))).toBe(true);
    expect(verifyMp4Initialization(Buffer.concat([ftyp, fragmented, box("mdat", Buffer.from("media"))]))).toBe(false);
    expect(verifyMp4Initialization(Buffer.concat([ftyp, box("moov", box("trak", Buffer.alloc(0)))]))).toBe(false);
    expect(verifyMp4Initialization(Buffer.concat([ftyp, fragmented.subarray(0, -1)]))).toBe(false);
  });
});
