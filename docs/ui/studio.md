# Studio components

Signed-in pages use the local shadcn-style Card, Badge, Button, Input, Textarea, and NativeSelect slots in `src/client/components/shadcn/primitives.tsx`. They use the same native tags and keyboard behavior as the existing studio, without introducing a second CSS framework.

- Put signed-in screens inside `AppShell`. Its Studio provider lets existing UI-kit components use the shared slots while leaving marketing and authentication pages on their existing presentation.
- Use native links for navigation, buttons for actions, and explicit labels for inputs. Use the existing shared UI-kit variants for status colors, focus indicators, and disabled states.
- Use the signed-in `/dashboard` prefix for new routes. Keep the `/app` alias for bookmarks; APIs still use `/api`.
- Run the `design-system-audit` browser suite after changing a shared primitive. It exercises the Studio at desktop, tablet, and mobile widths.

References: [shadcn component patterns](https://ui.shadcn.com/docs) and [theming](https://ui.shadcn.com/docs/theming).

Keep noninitial route modules lazy so opening the Dashboard does not download the editor, billing, or publishing UI. The Dashboard is in the entry bundle so the first Studio action does not wait for a separate route download. It must not mount or request Workspace data before authentication. Keep sample media off the initial route and preload the waiting game only after entering Configure, so it is ready when generation starts. Verify both sides with the `waiting-surface` browser suite.
