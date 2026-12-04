# AGENTS.md — Virality Engineering Operating System

Model-independent engineering operating instructions for `virality` (a YouTube-link-only pipeline turning long-form YouTube videos into 9:16 portrait MP4 clips, `.srt`/`.vtt` sidecars, styled burned-in captions, and sub-millisecond telemetry).

Every rule below applies equally regardless of which AI model, CLI, or human engineer operates in this repository. Never cite results you did not run after your final edit.

---

## 1. Runtime & Stack Constraints

- **Runtime:** Node.js `v22+` executing TypeScript directly via `--experimental-strip-types` (no build output directory). Always use explicit `.ts` extensions on relative imports.
- **TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true` ([tsconfig.json](tsconfig.json)). Keep zero unused locals/parameters (`tsc --noEmit --noUnusedLocals --noUnusedParameters`).
- **Dependencies:** Minimal footprint — only `@napi-rs/canvas` in `dependencies` (used by `src/clip/cutter/caption-burn.ts`). Do not add runtime libraries without a clear, verified bottleneck.
- **Host Media Tools:**
  - `ffmpeg` / `ffprobe` (note: macOS `ffmpeg 8.0.1` lacks `libass`/`subtitles` and `drawtext` filters).
  - `yt-dlp` resolved via `PATH` or `uvx yt-dlp` fallback (`src/media/youtube-ytdlp.ts`).
- **UI Architecture:**
  - `GET /` serves `src/ui/home.html`
  - `GET /dashboard` serves `src/ui/dashboard.html`
  - `GET /waitlist` serves `src/ui/waitlist.html`
  - `GET /assets/*` serves `src/ui/assets/*`
  - Note: `src/ui/index.html` is a legacy dual-section page retained in repo history and is no longer mounted by `src/server.ts`.

---

## 2. Repository Map

| Directory / File | Role |
| :--- | :--- |
| `AGENTS.md` | Operating rules, enforcement table, mandatory verification gates, self-improvement loop |
| `skills/` & `.agents/skills/` | Reusable model-independent agent capabilities (`SKILL.md` bundles) |
| `knowledge/` | Deep technical architecture, FFmpeg/caption mechanics, and segmentation internals |
| `playbooks/` | Repeatable workflows for features, bugfixes, benchmarks, and self-improvement retros |
| `verification/` | Executable structural invariant checks and isolated HTTP + FFmpeg smoke checks |
| `benchmarks/` | Reproducible performance regression checks against `notes/benchmarks.json` |
| `lessons/` | Postmortems, root causes, and architectural decisions (paired with `.audit/decisions.tsv`) |
| `evals/` | Automated contract, routing, and golden domain evaluations for project skills |
| `src/` & `test/` | Product implementation and automated unit/integration test suites |
| `.github/workflows/verify.yml` | GitHub Actions CI running `pnpm verify`, `pnpm evals`, and `pnpm benchmark:check` |
| `DESIGN_PRINCIPLES.md` & `notes/` | Detailed design contracts and committed benchmark baseline artifacts |

---

## 3. Core Invariants & Enforcement Table

Every invariant has a **single owning module** and an **automated enforcement check** so mistakes cannot recur silently.

| Invariant | Single Owner | Enforced By |
| :--- | :--- | :--- |
| Relative TS imports include `.ts` extension | Repo-wide (`src/`, `test/`, tooling) | `node --experimental-strip-types`, `verification/check-invariants.ts` |
| Zero unused locals/parameters & strict TS | `tsconfig.json` | `pnpm typecheck:strict` |
| Boundary `VideoId` parsing (`youtube.com`, `youtu.be`, 11-char ID) | `src/caption/video-id.ts` | `test/caption.test.ts`, `verification/check-invariants.ts` |
| Single LLM env resolver (`LLM_API_KEY` -> `GEMINI_API_KEY` -> `OPENAI_API_KEY`) | `src/clip/segmenter/factory.ts` | `test/llm-and-cli.test.ts`, `verification/check-invariants.ts` |
| Link-only workflow (no file uploads, `/api/upload` absent, `uploadId`/`filePath` rejected) | `src/server.ts`, `src/ui/home.html`, `src/ui/dashboard.html` | `test/server.test.ts`, `verification/check-invariants.ts` |
| Per-run output isolation (`<clipsDir>/<videoId>/<runId>/`) & per-`VideoId` `inFlight` coalescing | `src/server.ts`, `src/media/youtube-ytdlp.ts` | `test/clip-pipeline.test.ts`, `test/server.test.ts` |
| Test isolation (`createAppServer` tests pass temp `cacheDir`, `clipsDir`, `benchmarksPath`) | `test/server.test.ts` | `verification/check-invariants.ts` |
| Boundary `resolve()`, 2-level `escapeSubtitlesFilterPath`, 3-col `ffmpeg -filters` regex, explicit `"burn"` guard | `src/clip/cutter/ffmpeg.ts` | `test/clip-pipeline.test.ts` |
| Styled edited caption burn via `@napi-rs/canvas` + `ffconcat` overlay + temp cleanup | `src/clip/cutter/caption-burn.ts`, `src/clip/cutter/ffmpeg.ts` | `test/clip-pipeline.test.ts`, `test/server.test.ts`, `verification/smoke-server.ts` |
| No raw shell interpolation (`exec(`) in `src/` (always `execFile` with arg arrays) | `src/` media & FFmpeg wrappers | `verification/check-invariants.ts` |
| Docs, skills, and eval contracts match live files/routes | `AGENTS.md`, `skills/`, `evals/` | `evals/run-evals.ts`, `verification/check-invariants.ts` |

---

## 4. Standard Verification Commands

Run the narrowest fast checks during iteration, then run the full gate after your final edit:

```sh
pnpm typecheck:strict   # tsc --noEmit --noUnusedLocals --noUnusedParameters
pnpm test               # unit & real-ffmpeg integration tests in test/**/*.test.ts
pnpm verify             # strict typecheck + structural invariants + tests + isolated HTTP/FFmpeg smoke
pnpm benchmark:check    # deterministic offline segmentation + 720x1280 portrait encoder regression check
pnpm evals              # skill frontmatter/contract checks, routing evals, and golden domain assertions
```

Rules for reporting:
- Run checks **after** your final edit (never rely on stale outputs before the last edit).
- Distinguish **offline/synthetic** checks from **live YouTube/LLM** runs and name any unexecuted path (for example, `subtitles=` `libass` burn on a host lacking `libass`).
- Follow [`benchmarks/README.md`](benchmarks/README.md) before reporting any performance claim (interleaved rounds, error counts, median + range, named limiter).

---

## 5. Self-Improvement Loop (Mandatory After Every Task)

Every bug, surprise, review finding, or operator correction must leave the repository permanently harder to break:

1. **Fix the root cause** at the owning boundary (never patch downstream symptoms).
2. **Encode at the highest level that catches it:**
   - Type system / discriminated union / branded type (`VideoId`, `ClipId`)
   - Static or structural guard in `verification/check-invariants.ts`
   - Behavioral test in `test/*.test.ts` or `verification/smoke-server.ts`
   - Agent eval case in `evals/` (when an agent missed a skill, route, or contract)
   - Prose in `lessons/incident-log.md`, `knowledge/`, `skills/`, or `AGENTS.md` **last** (only for judgment calls or host constraints that code cannot check alone).
3. **Prove the check fails** on the broken behavior (or missing guard) before accepting it as protection.
4. **Log the decision** by appending a row to [`.audit/decisions.tsv`](.audit/decisions.tsv) and updating [`lessons/incident-log.md`](lessons/incident-log.md) when a new mistake class or architectural trade-off is discovered.
5. **Run `skills/harden-from-lesson/SKILL.md`** or `playbooks/self-improvement-retro.md` after non-trivial tasks.
