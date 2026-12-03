import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GlobalFonts, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";

export type SubtitleStyle = "classic" | "bold";

export interface EditableCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface CaptionBurnPlan {
  readonly ffconcatPath: string;
  readonly overlayYOffset: number;
  readonly cleanupDir: string;
}

interface SubtitleStyleSpec {
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly borderColor: string | null;
  readonly borderWidthPx: number;
  readonly fontWeight: number;
  readonly fontSizeScale: number;
  readonly shadowColor: string;
  readonly shadowBlur: number;
}

const SUBTITLE_STYLE_SPECS: Record<SubtitleStyle, SubtitleStyleSpec> = {
  classic: {
    textColor: "#f8f8f0",
    backgroundColor: "rgba(23, 25, 20, 0.84)",
    borderColor: null,
    borderWidthPx: 0,
    fontWeight: 700,
    fontSizeScale: 1,
    shadowColor: "rgba(0, 0, 0, 0.45)",
    shadowBlur: 3,
  },
  bold: {
    textColor: "#c5fa52",
    backgroundColor: "rgba(23, 25, 20, 0.92)",
    borderColor: "#c5fa52",
    borderWidthPx: 2,
    fontWeight: 800,
    fontSizeScale: 1.06,
    shadowColor: "rgba(0, 0, 0, 0.55)",
    shadowBlur: 4,
  },
};

const MAX_CAPTION_LINES = 4;

interface BannerLayout {
  readonly width: number;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly padX: number;
  readonly padY: number;
  readonly cornerRadius: number;
  readonly outerMargin: number;
  readonly maxPillWidth: number;
  readonly maxTextWidth: number;
  readonly bannerHeight: number;
  readonly overlayYOffset: number;
}

let cachedFontFamily: string | null = null;

function resolveCanvasFontFamily(): string {
  if (cachedFontFamily !== null) {
    return cachedFontFamily;
  }
  const candidates = ["Helvetica Neue", "Arial", "Liberation Sans", "DejaVu Sans"];
  const installed = candidates.filter((family) => GlobalFonts.has(family));
  const families = installed.length > 0 ? installed : ["Helvetica Neue", "Arial"];
  const quoted = families.map((family) => (family.includes(" ") ? `"${family}"` : family));
  cachedFontFamily = `${quoted.join(", ")}, sans-serif`;
  return cachedFontFamily;
}

function computeBannerLayout(
  rawWidth: number,
  rawHeight: number,
  spec: SubtitleStyleSpec,
): BannerLayout {
  const width = Math.max(2, Math.round(rawWidth));
  const height = Math.max(2, Math.round(rawHeight));
  const isPortrait = height > width;
  const overlayYOffset = Math.round(height * (isPortrait ? 0.14 : 0.08));
  const maxAllowedBannerHeight = Math.max(24, height - overlayYOffset - Math.round(height * 0.04));

  const rawFontSize = Math.min(width * 0.05, height * 0.054) * spec.fontSizeScale;
  const fontSize = Math.max(11, Math.round(rawFontSize));
  const lineHeight = Math.max(fontSize + 3, Math.round(fontSize * 1.28));
  const padX = Math.max(8, Math.round(fontSize * 0.6));
  const padY = Math.max(4, Math.round(fontSize * 0.36));
  const cornerRadius = Math.max(4, Math.round(fontSize * 0.3));
  const outerMargin = Math.max(3, spec.borderWidthPx + 3);
  const idealBannerHeight = MAX_CAPTION_LINES * lineHeight + padY * 2 + outerMargin * 2;
  const bannerHeight = Math.min(maxAllowedBannerHeight, idealBannerHeight);
  const maxPillWidth = Math.max(20, Math.round(width * 0.88));
  const maxTextWidth = Math.max(12, maxPillWidth - padX * 2);

  return {
    width,
    fontSize,
    lineHeight,
    padX,
    padY,
    cornerRadius,
    outerMargin,
    maxPillWidth,
    maxTextWidth,
    bannerHeight,
    overlayYOffset,
  };
}

function breakLongWord(ctx: SKRSContext2D, word: string, maxWidth: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const ch of word) {
    const candidate = `${current}${ch}`;
    if (current.length > 0 && ctx.measureText(candidate).width > maxWidth) {
      parts.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts;
}

function fitEllipsis(ctx: SKRSContext2D, line: string, maxWidth: number): string {
  const suffix = "...";
  let trimmed = line.trimEnd();
  while (trimmed.length > 0 && ctx.measureText(`${trimmed}${suffix}`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return trimmed.length > 0 ? `${trimmed}${suffix}` : suffix;
}

function wrapCueLines(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter((w) => w.length > 0);
    let currentLine = "";

    for (const word of words) {
      const candidate = currentLine.length > 0 ? `${currentLine} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        currentLine = candidate;
        continue;
      }

      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = "";
      }

      if (ctx.measureText(word).width <= maxWidth) {
        currentLine = word;
      } else {
        const chunks = breakLongWord(ctx, word, maxWidth);
        for (let i = 0; i < chunks.length - 1; i++) {
          lines.push(chunks[i]!);
        }
        currentLine = chunks[chunks.length - 1] ?? "";
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
  }

  if (lines.length <= MAX_CAPTION_LINES) {
    return lines;
  }

  const clamped = lines.slice(0, MAX_CAPTION_LINES);
  const lastIdx = clamped.length - 1;
  clamped[lastIdx] = fitEllipsis(ctx, clamped[lastIdx]!, maxWidth);
  return clamped;
}

async function renderCuePng(
  text: string,
  spec: SubtitleStyleSpec,
  layout: BannerLayout,
  fontString: string,
): Promise<Buffer> {
  const canvas = createCanvas(layout.width, layout.bannerHeight);
  const ctx = canvas.getContext("2d");
  ctx.font = fontString;

  const lines = wrapCueLines(ctx, text, layout.maxTextWidth);
  if (lines.length === 0) {
    return canvas.encode("png");
  }

  const maxLineWidth = Math.max(...lines.map((line) => ctx.measureText(line).width));
  const pillWidth = Math.min(layout.maxPillWidth, Math.ceil(maxLineWidth) + layout.padX * 2);
  const pillHeight = Math.min(
    layout.bannerHeight - layout.outerMargin * 2,
    lines.length * layout.lineHeight + layout.padY * 2,
  );
  const pillX = Math.round((layout.width - pillWidth) / 2);
  const pillY = layout.bannerHeight - layout.outerMargin - pillHeight;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillWidth, pillHeight, layout.cornerRadius);
  ctx.fillStyle = spec.backgroundColor;
  ctx.fill();
  if (spec.borderColor !== null && spec.borderWidthPx > 0) {
    ctx.lineWidth = spec.borderWidthPx;
    ctx.strokeStyle = spec.borderColor;
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.font = fontString;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = spec.textColor;
  ctx.shadowColor = spec.shadowColor;
  ctx.shadowBlur = spec.shadowBlur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 1;

  const centerX = layout.width / 2;
  const textAreaTop = pillY + layout.padY;
  const effectiveLineHeight = (pillHeight - layout.padY * 2) / lines.length;
  for (let i = 0; i < lines.length; i++) {
    const centerY = textAreaTop + (i + 0.5) * effectiveLineHeight;
    ctx.fillText(lines[i]!, centerX, centerY);
  }
  ctx.restore();

  return canvas.encode("png");
}

function escapeConcatFilePath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function formatDurationSec(durationMs: number): string {
  return (durationMs / 1000).toFixed(3);
}

export function normalizeOverlayCues(
  cues: readonly EditableCue[],
  clipDurationMs: number,
): EditableCue[] {
  if (!Number.isFinite(clipDurationMs) || clipDurationMs <= 0 || cues.length === 0) {
    return [];
  }

  const maxMs = Math.round(clipDurationMs);
  if (maxMs <= 0) {
    return [];
  }

  const clamped = cues
    .filter((cue) => Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs))
    .map((cue) => ({
      startMs: Math.max(0, Math.min(maxMs, Math.round(cue.startMs))),
      endMs: Math.max(0, Math.min(maxMs, Math.round(cue.endMs))),
      text: cue.text.trim(),
    }))
    .filter((cue) => cue.text.length > 0 && cue.endMs > cue.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const normalized: EditableCue[] = [];
  let prevEndMs = 0;

  for (const cue of clamped) {
    const startMs = Math.max(cue.startMs, prevEndMs);
    if (cue.endMs <= startMs) {
      continue;
    }
    normalized.push({
      startMs,
      endMs: cue.endMs,
      text: cue.text,
    });
    prevEndMs = cue.endMs;
  }

  return normalized;
}

export interface RenderCaptionOverlayParams {
  readonly outDir: string;
  readonly width: number;
  readonly height: number;
  readonly clipDurationMs: number;
  readonly cues: readonly EditableCue[];
  readonly style: SubtitleStyle;
}

export async function renderCaptionOverlayPlan(
  params: RenderCaptionOverlayParams,
): Promise<CaptionBurnPlan | null> {
  const normalized = normalizeOverlayCues(params.cues, params.clipDurationMs);
  if (normalized.length === 0) {
    return null;
  }

  const spec = SUBTITLE_STYLE_SPECS[params.style];
  const layout = computeBannerLayout(params.width, params.height, spec);
  const fontString = `${spec.fontWeight} ${layout.fontSize}px ${resolveCanvasFontFamily()}`;

  const cleanupDir = resolve(params.outDir, `.overlay-${randomBytes(6).toString("hex")}`);
  await mkdir(cleanupDir, { recursive: true });

  try {
    const emptyPngPath = join(cleanupDir, "empty.png");
    const emptyCanvas = createCanvas(layout.width, layout.bannerHeight);
    const pngWrites: Array<Promise<void>> = [
      emptyCanvas.encode("png").then((buf) => writeFile(emptyPngPath, buf)),
    ];

    const pngPathByText = new Map<string, string>();
    let uniqueIndex = 0;
    for (const cue of normalized) {
      if (pngPathByText.has(cue.text)) {
        continue;
      }
      const pngPath = join(cleanupDir, `cue-${uniqueIndex}.png`);
      uniqueIndex += 1;
      pngPathByText.set(cue.text, pngPath);
      pngWrites.push(
        renderCuePng(cue.text, spec, layout, fontString).then((buf) => writeFile(pngPath, buf)),
      );
    }

    await Promise.all(pngWrites);

    const ffconcatLines: string[] = ["ffconcat version 1.0"];
    const emptyFileLine = `file '${escapeConcatFilePath(emptyPngPath)}'`;
    let cursorMs = 0;

    for (const cue of normalized) {
      if (cue.startMs > cursorMs) {
        ffconcatLines.push(emptyFileLine);
        ffconcatLines.push(`duration ${formatDurationSec(cue.startMs - cursorMs)}`);
      }
      const cuePngPath = pngPathByText.get(cue.text)!;
      ffconcatLines.push(`file '${escapeConcatFilePath(cuePngPath)}'`);
      ffconcatLines.push(`duration ${formatDurationSec(cue.endMs - cue.startMs)}`);
      cursorMs = cue.endMs;
    }

    const totalMs = Math.round(params.clipDurationMs);
    if (cursorMs < totalMs) {
      ffconcatLines.push(emptyFileLine);
      ffconcatLines.push(`duration ${formatDurationSec(totalMs - cursorMs)}`);
    }

    ffconcatLines.push(emptyFileLine);

    const ffconcatPath = join(cleanupDir, "overlay.ffconcat");
    await writeFile(ffconcatPath, `${ffconcatLines.join("\n")}\n`, "utf8");

    return {
      ffconcatPath,
      overlayYOffset: layout.overlayYOffset,
      cleanupDir,
    };
  } catch (err) {
    await rm(cleanupDir, { recursive: true, force: true });
    throw err;
  }
}
