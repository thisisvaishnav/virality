# Playbook: Feature Delivery in Virality

Use this workflow when adding or modifying product behavior in `src/`.

## Steps

1. **Locate Single Owners (`knowledge/architecture.md`):**
   - Check which module owns the state/protocol (`CaptionService`, `factory.ts`, `ClipService`, `FfmpegVideoCutter`, `YouTubeYtDlpMediaProvider`, `server.ts`).
   - Do not add a second env resolver, URL parser, or upload mechanism.
2. **Load Domain Skills:**
   - UI changes (`/`, `/dashboard`, `/waitlist`) -> read `.agents/skills/landing-page-design/SKILL.md` first.
   - Caption/FFmpeg changes -> read `knowledge/media-and-ffmpeg.md` and `skills/debug-caption-and-cut-pipeline/SKILL.md`.
3. **Maintain Link-Only & Isolation Contracts:**
   - Reject `uploadId`/`filePath` and keep zero `<input type="file">` controls.
   - Isolate per-run outputs under `<clipsDir>/<videoId>/<runId>/`.
   - Ensure every test passes `cacheDir`, `clipsDir`, and `benchmarksPath` under `mkdtemp`.
4. **Update Docs & Contracts in the Same Diff:**
   - Update `knowledge/` if routes, types, or limits changed.
   - Update `skills/verify-virality/features/` if user-facing behavior changed.
5. **Run Full Gates After Final Edit:**
   - `pnpm verify` (`typecheck:strict`, `check-invariants`, `pnpm test`, `smoke-server`)
   - `pnpm evals`
   - If performance-sensitive code changed, run `pnpm benchmark:check`.
6. **Log & Harden:**
   - Append a decision row to `.audit/decisions.tsv`.
