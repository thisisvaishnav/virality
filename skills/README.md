# Virality Agent Skills

Project-specific, model-independent capabilities stored as portable `SKILL.md` bundles.

| Skill | Location | When to Load |
| :--- | :--- | :--- |
| `verify-virality` | [`skills/verify-virality/SKILL.md`](verify-virality/SKILL.md) | Proving HTTP routes, link-only studio export, Range MP4 streaming, waitlist, CLI, or benchmark endpoints end-to-end |
| `debug-caption-and-cut-pipeline` | [`skills/debug-caption-and-cut-pipeline/SKILL.md`](debug-caption-and-cut-pipeline/SKILL.md) | Diagnosing YouTube Innertube errors, `srv3` cue splits, `yt-dlp`/`uvx` failures, `ffmpeg` escaping/`libass` issues, or Canvas burn issues |
| `harden-from-lesson` | [`skills/harden-from-lesson/SKILL.md`](harden-from-lesson/SKILL.md) | After fixing a bug, handling a review finding, or receiving a correction — converts lessons into structural checks, tests, and evals |
| `landing-page-design` | [`.agents/skills/landing-page-design/SKILL.md`](../.agents/skills/landing-page-design/SKILL.md) | Editing or reviewing `src/ui/home.html`, `src/ui/dashboard.html`, `src/ui/waitlist.html`, or marketing/UI copy and layout |

Every skill in `skills/` and `.agents/skills/` is contract-tested by `pnpm evals` (`evals/run-evals.ts`).
