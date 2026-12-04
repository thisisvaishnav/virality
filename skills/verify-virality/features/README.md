# Virality Feature Verification Map

Every user-facing feature in `virality` has a dedicated verification contract below. A change to a surface is not complete until its mapped feature checks pass.

| Feature | Surface | Feature Guide |
| :--- | :--- | :--- |
| Marketing pages & Waitlist | `GET /`, `GET /waitlist`, `GET /assets/*`, `GET`/`POST /api/waitlist` | [marketing-and-waitlist.md](marketing-and-waitlist.md) |
| Link-only Clip Studio | `GET /dashboard`, `POST /api/plan`, `POST /api/export`, `/api/media/clips/*` | [link-only-studio.md](link-only-studio.md) |
| Batch Clip CLI & API | `POST /api/clips`, `src/cli.ts` (`pnpm start`) | [batch-clip-cli-and-api.md](batch-clip-cli-and-api.md) |
| Benchmarks & Telemetry | `GET /api/benchmarks`, `POST /api/benchmarks/run`, `pnpm benchmark` | [benchmarks-and-telemetry.md](benchmarks-and-telemetry.md) |
