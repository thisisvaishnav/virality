# Virality overnight test report

**Branch:** `overnight-tests`  
**Starting commit:** `5ed443eb1cd9bd99e93ad414a17b9522ae150bd4` (dashboard draft at task start)  
**Verified commit:** `1ebe2887480be2d742d6d00da7522b3b86d41db8`  

No writes to `main`, no production deploys, no design changes, and no source files deleted. The project already used Playwright Core; `axe-core` was the only new dependency and is test-only.

## Verification

[GitHub Actions run #48891116199](https://github.com/thisisvaishnav/virality/actions/runs/48891116199) completed successfully on the exact commit above.

- Full Playwright pass 1: **20/20 suites**, 3m 48s of suite time.
- Full Playwright pass 2: **20/20 suites**, 3m 46s of suite time.
- Unit and integration tests: **189/189 passed** across 41 files. Lint, TypeScript, and the production build also passed.

## Bugs found and fixed

| Type | Finding | Fix |
| --- | --- | --- |
| Site bug | Malformed URL encoding in job and project IDs threw `URI malformed`, leaving a blank page. | Show the existing not-found page. Added a regression for each route. |
| Site bug | Two overlapping signup bootstrap requests for the same verified identity could incorrectly return `EMAIL_EXISTS`. | Make the second lookup idempotent for the same verified identity only. A distinct identity still gets the original conflict response. Added a deterministic PostgreSQL/API regression. |
| Accessibility | The workspace switcher and Configure link did not expose their visible wording as their accessible names. | Match accessible names to visible text and make spacing between label segments explicit. |
| Accessibility | The plan comparison and minute ledger could scroll horizontally on mobile without a keyboard-focusable region. | Give each table a named, focusable scroll area without changing its styling. |
| Test bugs | Mobile sidebar and workspace-picker assertions still targeted retired labels. The clipboard fixture also depended on a helper unavailable inside the browser. | Assert the actual link destinations and picker labels, and replace the clipboard fixture with a self-contained browser stub. The initial two sidebar/picker corrections were already in the base commit. |

## Coverage added

- Desktop and 390 px mobile navigation, protected redirects, browser history, query-driven views, and missing jobs and projects.
- Empty and bad inputs on public, signup, sign-in, studio and Configure pages, including assertions that rejected input does not send email or start processing.
- Collapsible-sidebar persistence, library retry after a simulated failure, favoriting and unfavoriting clips, and the issue-report clipboard fallback.
- Same-origin link audit for HTTP errors, missing app routes and broken fragments.
- Console errors, uncaught page errors and axe WCAG 2.0/2.1 A/AA checks across 17 public and signed-in views at two viewport sizes. Only the expected fixture 401 before email confirmation is exempted, not the bootstrap 409.
- The existing suites still cover onboarding, processing and the waiting game, editing and exports, workspaces and seats, approval and scheduling, billing, and retention.

## Limits and uncertainties

Tests ran in Chromium with local service fixtures and disposable PostgreSQL. They did not hit live OAuth, checkout, downloads from video providers, social posting, or deployment. The link audit does not visit third-party sites or replay privileged API/download URLs. Safari, Firefox, all dynamic control/permission combinations, and manual screen-reader testing were not covered. Later commits made separately to the repository are not part of this tested snapshot. The build still warns about an existing large client chunk.
