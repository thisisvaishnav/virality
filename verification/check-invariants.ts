import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface InvariantViolation {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

async function listFiles(dir: string, ext: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await listFiles(full, ext)));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      result.push(full);
    }
  }
  return result;
}

function rel(filePath: string): string {
  return relative(REPO_ROOT, filePath);
}

async function checkRelativeTsImports(tsFiles: readonly string[]): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];
  const importRegex = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["'](\.[^"']+)["']/g;

  for (const filePath of tsFiles) {
    const content = await readFile(filePath, "utf8");
    for (const match of content.matchAll(importRegex)) {
      const specifier = match[1]!;
      if (!specifier.endsWith(".ts") && !specifier.endsWith(".json")) {
        violations.push({
          rule: "explicit-ts-import",
          file: rel(filePath),
          detail: `Relative import '${specifier}' must end with '.ts' for Node --experimental-strip-types`,
        });
      }
    }
  }
  return violations;
}

async function checkSingleOwners(srcFiles: readonly string[]): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];

  for (const filePath of srcFiles) {
    const relativePath = rel(filePath);
    const content = await readFile(filePath, "utf8");

    if (
      relativePath !== "src/clip/segmenter/factory.ts" &&
      /(?:process\.env|env\s*\[|env\s*\.)[\s\S]{0,40}\b(?:LLM_API_KEY|GEMINI_API_KEY|OPENAI_API_KEY)\b/.test(
        content,
      )
    ) {
      violations.push({
        rule: "single-llm-env-owner",
        file: relativePath,
        detail: "LLM env vars must only be read in src/clip/segmenter/factory.ts (resolveLlmConfigFromEnv)",
      });
    }

    if (
      relativePath !== "src/caption/providers/innertube-android.ts" &&
      /INNERTUBE_ANDROID_CONFIG|youtubei\/v1\/player/.test(content)
    ) {
      violations.push({
        rule: "single-innertube-owner",
        file: relativePath,
        detail: "Innertube protocol config belongs solely in src/caption/providers/innertube-android.ts",
      });
    }

    const childProcMatch = /import\s+\{([^}]+)\}\s+from\s+["']node:child_process["']/.exec(content);
    if (childProcMatch) {
      const imported = childProcMatch[1]!.split(",").map((s) => s.trim());
      if (imported.some((name) => name === "exec" || name === "execSync" || name.startsWith("exec as "))) {
        violations.push({
          rule: "no-shell-exec",
          file: relativePath,
          detail: "Use execFile/spawn with explicit argument arrays instead of shell-interpolated child_process.exec",
        });
      }
    }
  }

  return violations;
}

async function checkLinkOnlyContract(): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];
  const activeUiFiles = ["src/ui/home.html", "src/ui/dashboard.html", "src/ui/waitlist.html"];

  for (const uiRel of activeUiFiles) {
    const fullPath = join(REPO_ROOT, uiRel);
    const html = await readFile(fullPath, "utf8");
    if (/type\s*=\s*["']file["']/i.test(html)) {
      violations.push({
        rule: "link-only-ui",
        file: uiRel,
        detail: "Active UI must not contain <input type='file'> (YouTube link-only workflow)",
      });
    }
    if (/\/api\/upload|indexedDB/i.test(html)) {
      violations.push({
        rule: "link-only-ui",
        file: uiRel,
        detail: "Active UI must not reference /api/upload or indexedDB",
      });
    }
  }

  const serverPath = join(REPO_ROOT, "src/server.ts");
  const serverContent = await readFile(serverPath, "utf8");
  if (/["']\/api\/upload["']/.test(serverContent)) {
    violations.push({
      rule: "link-only-server",
      file: "src/server.ts",
      detail: "Server must not expose an /api/upload route",
    });
  }
  if (!serverContent.includes('body["uploadId"]') || !serverContent.includes('body["filePath"]')) {
    violations.push({
      rule: "link-only-server",
      file: "src/server.ts",
      detail: "parseExportRequest in src/server.ts must reject uploadId and filePath",
    });
  }

  return violations;
}

async function checkTestIsolation(testFiles: readonly string[]): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];

  for (const filePath of testFiles) {
    const content = await readFile(filePath, "utf8");
    const callRegex = /createAppServer\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
    for (const match of content.matchAll(callRegex)) {
      const optionsBlock = match[1]!;
      const requiredKeys = ["cacheDir", "clipsDir", "benchmarksPath"] as const;
      const missing = requiredKeys.filter((key) => !new RegExp(`\\b${key}\\b`).test(optionsBlock));
      if (missing.length > 0) {
        violations.push({
          rule: "test-server-isolation",
          file: rel(filePath),
          detail: `createAppServer({...}) in tests must pass ${missing.join(", ")} under tempDir (prevents L-06 .cache pollution)`,
        });
      }
    }
  }

  return violations;
}

async function checkFfmpegSafetyGuards(): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];
  const ffmpegRel = "src/clip/cutter/ffmpeg.ts";
  const content = await readFile(join(REPO_ROOT, ffmpegRel), "utf8");

  const requiredPatterns: Array<{ readonly label: string; readonly regex: RegExp }> = [
    { label: "3-col ffmpeg -filters regex", regex: /\[T\.\]\[S\.\]\[C\.\]\?/ },
    { label: "escapeSubtitlesFilterPath", regex: /function escapeSubtitlesFilterPath\(/ },
    { label: "resolve(mediaPath) entry guard", regex: /resolve\((?:mediaPath|req\.mediaPath)\)/ },
    { label: "resolve(opts.outDir) entry guard", regex: /resolve\((?:opts\.outDir|req\.outDir)\)/ },
  ];

  for (const check of requiredPatterns) {
    if (!check.regex.test(content)) {
      violations.push({
        rule: "ffmpeg-boundary-safety",
        file: ffmpegRel,
        detail: `Missing required FFmpeg boundary guard: ${check.label}`,
      });
    }
  }

  return violations;
}

async function main(): Promise<void> {
  const srcFiles = await listFiles(join(REPO_ROOT, "src"), ".ts");
  const testFiles = await listFiles(join(REPO_ROOT, "test"), ".ts");
  const verificationFiles = await listFiles(join(REPO_ROOT, "verification"), ".ts");
  const benchmarkToolFiles = await listFiles(join(REPO_ROOT, "benchmarks"), ".ts");
  const evalFiles = await listFiles(join(REPO_ROOT, "evals"), ".ts");

  const allTsFiles = [
    ...srcFiles,
    ...testFiles,
    ...verificationFiles,
    ...benchmarkToolFiles,
    ...evalFiles,
  ];

  const violations = [
    ...(await checkRelativeTsImports(allTsFiles)),
    ...(await checkSingleOwners(srcFiles)),
    ...(await checkLinkOnlyContract()),
    ...(await checkTestIsolation(testFiles)),
    ...(await checkFfmpegSafetyGuards()),
  ];

  if (violations.length === 0) {
    process.stdout.write(
      `Invariants OK: checked ${allTsFiles.length} TypeScript files and 3 active UI surfaces (0 violations).\n`,
    );
    return;
  }

  for (const v of violations) {
    process.stderr.write(`[FAIL] (${v.rule}) ${v.file}: ${v.detail}\n`);
  }
  process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`Invariant checker failed: ${String(err)}\n`);
  process.exitCode = 1;
});
