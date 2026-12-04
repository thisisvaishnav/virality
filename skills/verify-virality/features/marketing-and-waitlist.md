# Feature: Marketing Homepage & Early Access Waitlist

## Sub-features
- `GET /` (`src/ui/home.html`) with hero, example assets (`/assets/*.jpg`), CTA links to `/dashboard` and `/waitlist`, zero file-upload UI.
- `GET /waitlist` (`src/ui/waitlist.html`) dark-mode waitlist form (`YouTube`, `Podcast`, `Agency` roles).
- `GET /api/waitlist` and `POST /api/waitlist` backed by `<cacheDir>/waitlist.jsonl`.

## How to get to it (user POV)
Visit `/` for the marketing homepage, click through to `/waitlist`, enter a valid email + role, and submit.

## Driving it with HTTP / Smoke Script
1. `GET /` -> `200`, contains `href="/dashboard"` and `href="/waitlist"`, zero `type="file"` inputs.
2. `GET /assets/surfer_wave_clip.jpg` -> `200`, `image/jpeg`, non-empty bytes; traversal `/assets/..%2fserver.ts` -> `400`; malformed encoding `/assets/%ZZ` -> `400`.
3. `GET /api/waitlist` -> `200`, `{ totalCount >= 417 }`.
4. `POST /api/waitlist` with invalid email -> `400`; valid new email -> `201` with `{ ok: true, position, inviteUrl }`; repeat same email (any case) -> `200` with identical `position`.

## Gotchas
- Always test `/api/waitlist` against a temp `cacheDir`. Writing into `./.cache/media/waitlist.jsonl` mutates workspace state.
- `GET /assets/*` only permits `.jpg`, `.jpeg`, `.png`, `.svg`, and `.webp`.
