import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_VIRAL_CORPUS, evaluateProposals } from "../src/benchmark/corpus.ts";
import { parseTimedtextWithWords } from "../src/caption/providers/innertube-android.ts";
import { parseVideoId } from "../src/caption/video-id.ts";
import { normalizeOverlayCues } from "../src/clip/cutter/caption-burn.ts";
import { resolveLlmConfigFromEnv } from "../src/clip/segmenter/factory.ts";
import { ViralHeuristicSegmenter } from "../src/clip/segmenter/viral-heuristic.ts";

interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly filePath: string;
}

interface RoutingCase {
  readonly id: string;
  readonly prompt: string;
  readonly expectedSkill: string;
  readonly expectedPlaybook: string;
  readonly minMatchedKeywords: number;
}

interface EvalOutcome {
  readonly category: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

function parseSkillMarkdown(raw: string, filePath: string): SkillFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!match) {
    throw new Error(`Missing YAML frontmatter in ${filePath}`);
  }
  const yamlBlock = match[1]!;
  const body = match[2]!;
  const nameMatch = /^name:\s*(.+)$/m.exec(yamlBlock);
  const descMatch = /^description:\s*(.+)$/m.exec(yamlBlock);
  const stripQuotes = (value: string): string => value.trim().replace(/^["']|["']$/g, "");

  const name = nameMatch ? stripQuotes(nameMatch[1]!) : "";
  const description = descMatch ? stripQuotes(descMatch[1]!) : "";
  if (!name || !description) {
    throw new Error(`Frontmatter must define non-empty name and description in ${filePath}`);
  }
  return { name, description, body, filePath };
}

async function discoverSkills(): Promise<Map<string, SkillFrontmatter>> {
  const roots = [join(REPO_ROOT, "skills"), join(REPO_ROOT, ".agents", "skills")];
  const skills = new Map<string, SkillFrontmatter>();

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = join(root, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) {
        throw new Error(`Skill directory ${entry.name} under ${root} is missing SKILL.md`);
      }
      const raw = await readFile(skillFile, "utf8");
      const parsed = parseSkillMarkdown(raw, skillFile);
      if (parsed.name !== entry.name) {
        throw new Error(`Skill name '${parsed.name}' does not match directory '${entry.name}'`);
      }
      if (skills.has(parsed.name)) {
        throw new Error(`Duplicate skill name '${parsed.name}' found at ${skillFile}`);
      }
      skills.set(parsed.name, parsed);
    }
  }
  return skills;
}

async function collectMarkdownFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectMarkdownFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(full);
    }
  }
  return files;
}

function extractRelativeMarkdownLinks(markdown: string): string[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, "");
  const links: string[] = [];
  const regex = /\[[^\]]+\]\(([^)]+)\)/g;
  for (const match of withoutFences.matchAll(regex)) {
    const target = match[1]!.trim();
    if (
      target.startsWith("http://") ||
      target.startsWith("https://") ||
      target.startsWith("mailto:") ||
      target.startsWith("#")
    ) {
      continue;
    }
    const cleanTarget = target.split("#")[0]!.trim();
    if (cleanTarget.length > 0) {
      links.push(cleanTarget);
    }
  }
  return links;
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9/_.-]+/)
      .filter((token) => token.length >= 3),
  );
}

async function runContractEvals(skills: Map<string, SkillFrontmatter>): Promise<EvalOutcome[]> {
  const outcomes: EvalOutcome[] = [];

  const requiredSkills = [
    "verify-virality",
    "debug-caption-and-cut-pipeline",
    "harden-from-lesson",
    "landing-page-design",
  ];
  for (const name of requiredSkills) {
    outcomes.push({
      category: "contract",
      name: `skill-present:${name}`,
      ok: skills.has(name),
      detail: skills.has(name) ? `found ${skills.get(name)!.filePath}` : `missing skill ${name}`,
    });
  }

  const verifySkill = skills.get("verify-virality");
  if (verifySkill) {
    const requiredSections = ["## 1. Launch", "## 2. Doctor", "## 3. Drive", "## 4. Evidence", "## 5. Cleanup"];
    const missing = requiredSections.filter((sec) => !verifySkill.body.includes(sec));
    outcomes.push({
      category: "contract",
      name: "verify-virality-sections",
      ok: missing.length === 0,
      detail: missing.length === 0 ? "all 5 required sections present" : `missing: ${missing.join(", ")}`,
    });

    const featuresDir = join(REPO_ROOT, "skills", "verify-virality", "features");
    const featureFiles = (await readdir(featuresDir)).filter((f) => f.endsWith(".md") && f !== "README.md");
    const requiredFeatureHeadings = [
      "## Sub-features",
      "## How to get to it (user POV)",
      "## Driving it with",
      "## Gotchas",
    ];
    for (const file of featureFiles) {
      const content = await readFile(join(featuresDir, file), "utf8");
      const missingHeadings = requiredFeatureHeadings.filter((h) => !content.includes(h));
      outcomes.push({
        category: "contract",
        name: `feature-map:${file}`,
        ok: missingHeadings.length === 0,
        detail:
          missingHeadings.length === 0
            ? "all 4 feature-map sections present"
            : `missing: ${missingHeadings.join(", ")}`,
      });
    }
  }

  const infraDirs = ["skills", "knowledge", "playbooks", "lessons", "verification", "benchmarks", "evals"];
  const mdFiles = [join(REPO_ROOT, "AGENTS.md")];
  for (const dir of infraDirs) {
    mdFiles.push(...(await collectMarkdownFiles(join(REPO_ROOT, dir))));
  }

  const brokenLinks: string[] = [];
  for (const mdFile of mdFiles) {
    const content = await readFile(mdFile, "utf8");
    const baseDir = dirname(mdFile);
    for (const link of extractRelativeMarkdownLinks(content)) {
      const resolved = resolve(baseDir, link);
      if (!existsSync(resolved)) {
        brokenLinks.push(`${mdFile}: ${link}`);
      }
    }
  }
  outcomes.push({
    category: "contract",
    name: "markdown-links-resolve",
    ok: brokenLinks.length === 0,
    detail:
      brokenLinks.length === 0
        ? `verified all relative links across ${mdFiles.length} markdown files`
        : `broken: ${brokenLinks.join("; ")}`,
  });

  const serverSource = await readFile(join(REPO_ROOT, "src", "server.ts"), "utf8");
  const expectedRoutes = [
    '"/"',
    '"/dashboard"',
    '"/waitlist"',
    '"/assets/"',
    '"/api/waitlist"',
    '"/api/plan"',
    '"/api/export"',
    '"/api/clips"',
    '"/api/media/clips/"',
    '"/api/benchmarks"',
    '"/api/benchmarks/run"',
  ];
  const missingRoutes = expectedRoutes.filter((route) => !serverSource.includes(route));
  outcomes.push({
    category: "contract",
    name: "documented-routes-live-in-server",
    ok: missingRoutes.length === 0,
    detail:
      missingRoutes.length === 0
        ? `verified ${expectedRoutes.length} HTTP routes in src/server.ts`
        : `missing routes: ${missingRoutes.join(", ")}`,
  });

  return outcomes;
}

async function runRoutingEvals(skills: Map<string, SkillFrontmatter>): Promise<EvalOutcome[]> {
  const raw = await readFile(join(__dirname, "skill-routing.json"), "utf8");
  const cases = JSON.parse(raw) as RoutingCase[];
  const outcomes: EvalOutcome[] = [];

  for (const testCase of cases) {
    const promptTokens = tokenize(testCase.prompt);
    let bestSkill = "";
    let bestScore = -1;
    let targetSkillScore = 0;

    for (const [name, skill] of skills.entries()) {
      const skillTokens = tokenize(`${name} ${skill.description}`);
      let overlap = 0;
      for (const token of promptTokens) {
        if (skillTokens.has(token)) {
          overlap += 1;
        }
      }
      if (name === testCase.expectedSkill) {
        targetSkillScore = overlap;
      }
      if (overlap > bestScore) {
        bestScore = overlap;
        bestSkill = name;
      }
    }

    const playbookExists = existsSync(join(REPO_ROOT, testCase.expectedPlaybook));
    const ok =
      bestSkill === testCase.expectedSkill &&
      targetSkillScore >= testCase.minMatchedKeywords &&
      playbookExists;

    outcomes.push({
      category: "routing",
      name: testCase.id,
      ok,
      detail: `matched='${bestSkill}' (overlap=${targetSkillScore}, min=${testCase.minMatchedKeywords}), playbook=${playbookExists}`,
    });
  }

  return outcomes;
}

async function runDomainEvals(): Promise<EvalOutcome[]> {
  const outcomes: EvalOutcome[] = [];

  // L-01: Rolling srv3 XML overlaps + unpunctuated ASR streams
  const srv3Rolling = `<?xml version="1.0" encoding="utf-8" ?>
  <timedtext format="3"><body>
    <p t="1000" d="4000"><s t="0">First</s><s t="400">sentence</s><s t="900">done.</s><s t="1400">Second</s></p>
    <p t="2800" d="3000"><s t="0">hook</s><s t="500">starts</s><s t="1000">here!</s></p>
  </body></timedtext>`;
  const parsedRolling = parseTimedtextWithWords(srv3Rolling);
  const monotonicRolling =
    parsedRolling.cues.length === 2 &&
    parsedRolling.cues[0]!.text === "First sentence done." &&
    parsedRolling.cues[1]!.text === "Second hook starts here!" &&
    parsedRolling.cues[0]!.endMs <= parsedRolling.cues[1]!.startMs &&
    parsedRolling.words.length === 7;
  outcomes.push({
    category: "domain",
    name: "L-01:srv3-rolling-sentence-split",
    ok: monotonicRolling,
    detail: `cues=${parsedRolling.cues.length}, words=${parsedRolling.words.length}`,
  });

  const unpunctuatedWords = Array.from({ length: 45 }, (_, idx) => `<s t="${idx * 400}">word${idx}</s>`).join("");
  const parsedAsr = parseTimedtextWithWords(
    `<timedtext format="3"><body><p t="0" d="25000">${unpunctuatedWords}</p></body></timedtext>`,
  );
  outcomes.push({
    category: "domain",
    name: "L-01:unpunctuated-asr-cue-cap",
    ok: parsedAsr.cues.length >= 3,
    detail: `produced ${parsedAsr.cues.length} bounded cues from 45 unpunctuated tokens`,
  });

  // L-01b: ViralHeuristicSegmenter corpus accuracy
  const segmenter = new ViralHeuristicSegmenter();
  const proposals = await segmenter.propose(DEFAULT_VIRAL_CORPUS.timeline, DEFAULT_VIRAL_CORPUS.options);
  const accuracy = evaluateProposals(
    DEFAULT_VIRAL_CORPUS.timeline,
    proposals,
    DEFAULT_VIRAL_CORPUS.goldViralSpans,
    DEFAULT_VIRAL_CORPUS.trapSpans,
  );
  const corpusPerfect =
    accuracy.cleanBoundaryRate === 1 &&
    accuracy.introOutroFreeRate === 1 &&
    accuracy.viralHitRate === 1;
  outcomes.push({
    category: "domain",
    name: "corpus:viral-heuristic-accuracy",
    ok: corpusPerfect,
    detail: `clean=${accuracy.cleanBoundaryRate}, introOutroFree=${accuracy.introOutroFreeRate}, viralHit=${accuracy.viralHitRate}`,
  });

  // L-05: Single LLM env precedence
  const resolved = resolveLlmConfigFromEnv({
    LLM_API_KEY: "primary",
    GEMINI_API_KEY: "secondary",
    OPENAI_API_KEY: "tertiary",
  });
  const geminiFallback = resolveLlmConfigFromEnv({
    GEMINI_API_KEY: "gemini-key",
    OPENAI_API_KEY: "openai-key",
  });
  const precedenceOk =
    resolved?.apiKey === "primary" &&
    geminiFallback?.apiKey === "gemini-key" &&
    geminiFallback?.baseUrl?.includes("generativelanguage.googleapis.com") === true;
  outcomes.push({
    category: "domain",
    name: "L-05:single-llm-env-precedence",
    ok: precedenceOk,
    detail: `primary=${resolved?.apiKey}, fallback=${geminiFallback?.apiKey}`,
  });

  // L-03: Canvas subtitle cue normalization
  const normalizedCues = normalizeOverlayCues(
    [
      { startMs: 1200, endMs: 2500, text: "Second" },
      { startMs: 0, endMs: 1600, text: "First" },
      { startMs: 500, endMs: 800, text: "   " },
    ],
    2000,
  );
  const cuesValid =
    normalizedCues.length === 2 &&
    normalizedCues[0]!.text === "First" &&
    normalizedCues[1]!.startMs === 1600 &&
    normalizedCues[1]!.endMs === 2000;
  outcomes.push({
    category: "domain",
    name: "L-03:canvas-overlay-cue-normalization",
    ok: cuesValid,
    detail: `normalizedCount=${normalizedCues.length}`,
  });

  // VideoId boundary parsing sanity
  const parsedId = parseVideoId("https://youtu.be/3FGRgi9QxwY?t=12");
  assert.equal(parsedId, "3FGRgi9QxwY");
  outcomes.push({
    category: "domain",
    name: "boundary:parseVideoId",
    ok: parsedId === "3FGRgi9QxwY",
    detail: `videoId=${parsedId}`,
  });

  return outcomes;
}

async function main(): Promise<void> {
  const skills = await discoverSkills();
  const outcomes = [
    ...(await runContractEvals(skills)),
    ...(await runRoutingEvals(skills)),
    ...(await runDomainEvals()),
  ];

  const failed = outcomes.filter((o) => !o.ok);
  for (const outcome of outcomes) {
    const marker = outcome.ok ? "PASS" : "FAIL";
    process.stdout.write(`[${marker}] (${outcome.category}) ${outcome.name}: ${outcome.detail}\n`);
  }

  process.stdout.write(
    `\nEvals summary: ${outcomes.length - failed.length}/${outcomes.length} passed, ${failed.length} failed\n`,
  );

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`Eval runner crashed: ${String(err)}\n`);
  process.exitCode = 1;
});
