# Clip Segmentation & Viral Scoring Internals

How `virality` selects clip spans across its five `SegmenterMode` implementations (`src/clip/segmenter/factory.ts`).

## 1. Mode Routing & Credential Resolution (`src/clip/segmenter/factory.ts`)

`createSegmenter(mode)` supports:
- `"pause"`: `PauseSemanticSegmenter` — pure heuristic baseline using pause thresholds (`400 ms`), target midpoint duration proximity, end punctuation, speech rate, and `?` in the first unit.
- `"viral"`: `ViralHeuristicSegmenter` — fast `O(N)` prefix-sum + bucketed candidate selector (`~1 ms` typical, `< 5 ms` at 1,500 cues).
- `"llm"`: `LlmSemanticSegmenter` — sends entire indexed cue list to `OpenAiCompatibleLlmClient` (falls back to `PauseSemanticSegmenter` on error/empty parse). Slow and token-heavy on long videos.
- `"hybrid"`: `HybridViralSegmenter` — two-stage funnel (`ViralHeuristicSegmenter` top-K candidates -> LLM rerank by candidate ID `C0..C(k-1)` -> clean heuristic backfill).
- `"auto"` (default): uses `HybridViralSegmenter` when `resolveLlmConfigFromEnv` finds a credential; otherwise uses `ViralHeuristicSegmenter` directly with zero network calls.

Credential lookup priority in `resolveLlmConfigFromEnv`:
1. `LLM_API_KEY` (with optional `LLM_BASE_URL`, `LLM_MODEL`)
2. `GEMINI_API_KEY` -> `https://generativelanguage.googleapis.com/v1beta/openai` (`LLM_MODEL ?? "gemini-3.5-flash-lite"`)
3. `OPENAI_API_KEY` (with `LLM_BASE_URL ?? OPENAI_BASE_URL`, `LLM_MODEL ?? OPENAI_MODEL`)

## 2. `ViralHeuristicSegmenter` (`src/clip/segmenter/viral-heuristic.ts`)

### Step A: Sentence Unit Construction
- `groupIntoSentenceUnits` merges cues until sentence punctuation (`[.!?]["')\]]*$`), inter-cue gap `>= 350 ms` (`pauseThresholdMs`), or `>= 35` words (`maxMergedWords`).
- `analyzeUnit` computes per-unit signals once:
  - Hook triggers (`STRONG_HOOK_WORD_REGEX`, `?`, `you`/`your`, `TOPIC_SHIFT_REGEX`)
  - Opener weaknesses (`UNRESOLVED_OPENER_REGEX`: `it/this/that/they/because/and/but/so...`, `startsLowercase`)
  - Ending quality (`hasDanglingEnd` checking trailing conjunctions/prepositions)
  - Payoff keywords (`faster/zero/offline/automatically/seconds/free/result/proven/shipped/saved`)
  - Explicit metrics (`EXPLICIT_METRIC_REGEX`: percentages, `$`, `ms`/`sec`/`fps`/`x`), plain numbers, filler noise, and intro/outro traps (`INTRO_GREETING_REGEX`, `OUTRO_CTA_REGEX`).

### Step B: Prefix Sums & `O(1)` Span Evaluation
- `buildPrefixSums` allocates six `Int32Array(n + 1)` arrays (`words`, `explicitMetrics`, `plainNumbers`, `fillers`, `intros`, `outros`) so any span `[i, j]` evaluates token/signal totals in `O(1)`.
- For every start unit `i`, the inner loop scans `j >= i` only while `spanDurationMs <= maxDurationMs`, maintaining an `O(1)` sliding window with **early break** once duration exceeds `maxDurationMs` — avoiding `O(N^2)` blowups on 2,400+ cue transcripts.
- Composite score formula:
  - `0.30 * hookScore + 0.22 * payoffScore + 0.18 * densityScore + 0.20 * boundaryScore + 0.10 * durationScore - 0.55 * introOutroPenalty` (clamped to `[0, 1]`).

### Step C: 100-Bucket Top-K Selection (`selectTopNonOverlapping`)
- Partitions valid spans into `SCORE_BUCKETS = 100` buckets (`99..0`) instead of sorting all `O(N*W)` spans.
- `"strict"` mode (standalone `propose`): picks non-overlapping spans (if `strictCleanOnly` first pass yields too few, second pass allows non-strict spans) sorted chronologically.
- `"iou"` mode (Stage 1 for `HybridViralSegmenter`): seeds strictly non-overlapping spans up to `maxClips`, then admits additional candidates up to `Math.max(maxClips * 3, 10)` whose pairwise IoU `<= 0.35` (`MAX_CANDIDATE_IOU`).

## 3. `HybridViralSegmenter` (`src/clip/segmenter/hybrid-viral.ts`)

1. Calls `heuristic.proposeCandidates(timeline, opts, candidateLimit, scope)`.
2. If `<= 1` candidate exists, skips LLM call and returns strict heuristic proposals.
3. Formats compact candidate digests (`[C0 | 32s | heur=0.84] ...`, capped at `MAX_SNIPPET_CHARS = 900`) so prompt size is **bounded regardless of video length** and the LLM picks valid candidate indices (it cannot hallucinate out-of-range timestamps).
4. Sorts LLM picks by `(score desc, rank asc)`, selects non-overlapping picks up to `maxClips`, falls back to strict heuristic picks on LLM error or zero valid picks, and backfills remaining slots with clean (`introOutroPenalty === 0` preferred) non-overlapping heuristic candidates.
