# Dependency and documentation audit

Baseline: commit `52f2dcd`. Run `pnpm audit:deps` to repeat the TypeScript scan.

| Check | Before | After |
| --- | ---: | ---: |
| Source modules | 158 | 162 |
| Runtime dependency cycles | 0 | 0 |
| Cycles including type imports | 0 | 0 |
| Client/server/shared boundary violations | 0 | 0 |

The composition roots and UI export barrel explain several high import counts. Import count alone did not justify splitting them. The following unnecessary dependencies were verified by inspecting the call sites:

- Queue loaded the analysis and source services to map database rows into API data. The queue and services now share [job](../src/server/db/analysis-job-dto.ts) and [project/source](../src/server/db/project-dtos.ts) mappers.
- Publishing loaded the rendering service only for the [clip mapper](../src/server/db/clip-dto.ts). Both now use the mapper directly.
- Analysis loaded the trial service to get the trial clip cap. [Plan definitions](../src/shared/plans.ts) now supply the cap; [trial status](../src/server/services/trial-status.ts) owns the shared read and state calculation for the auth session and trial service. The trial service still owns enforcement and mutations.

The [business rules](business-rules.md) now link to the code for tenancy, launch capability gates, retention, and minutes. The architecture and deployment guides distinguish current runtime behavior from the original decisions.

The scan does not prove that every workflow is loosely coupled. Configure and Project Review still coordinate several user-facing states; tighter boundaries there would need separately scoped behavior tests. Route names, DTO contracts, database schema, and deployment settings were not changed.
