# Studio components

Signed-in pages use the local shadcn-style Card, Badge, Button, Input, Textarea, and NativeSelect slots in [`primitives.tsx`](../../src/client/components/shadcn/primitives.tsx). They use the same native tags and keyboard behavior as the existing studio, without introducing a second CSS framework.

- Put signed-in screens inside `AppShell`. Its Studio provider lets existing UI-kit components use the shared slots while leaving marketing and authentication pages on their existing presentation.
- Use native links for navigation, buttons for actions, and explicit labels for inputs. Use the existing shared UI-kit variants for status colors, focus indicators, and disabled states.
- Use the signed-in `/dashboard` prefix for new routes. Keep the `/app` alias for bookmarks; APIs still use `/api`.
- Run `pnpm test:e2e design-system-audit` after changing a shared primitive. It exercises the Studio at desktop, tablet, and mobile widths.

References: [shadcn component patterns](https://ui.shadcn.com/docs) and [theming](https://ui.shadcn.com/docs/theming).

Keep billing, editor, and publishing routes lazy. The Dashboard is in the entry bundle, but it must not fetch Workspace data before authentication. Keep sample media off the initial Dashboard load. [ClipGenerationRoute](../../src/client/pages/ClipGenerationRoute.tsx) preloads the waiting game in Configure only when the game can be shown and there is no active job. Run `pnpm test:e2e waiting-surface` to check the initial load and waiting flow.
