# Virality deployment

- **Validation:** GitHub Actions runs once per pull request update targeting `main` and again after a push to `main`. A newer pull request commit supersedes an older check.
- **Production:** Cloudflare Workers Builds owns production deployment from `main`. Keep the repository root, build command `pnpm build`, and production deploy command `pnpm deploy` in the Worker’s Build settings.
- **Worker check:** CI bundles the Worker and built assets with Wrangler's dry run. It does not upload or deploy, use production credentials, or check runtime services.
- **Previews:** Use a separate Cloudflare preview configuration with isolated credentials and bindings if previews are needed. Don't target the production Worker from a preview command.
- **Vercel:** Not part of the repository’s GitHub Actions. A Vercel status or deployment originates from the Vercel project’s Git connection, which can be disconnected in that project’s Settings → Git without uninstalling the account-wide app.
- **Check a rollout:** Open the Cloudflare Workers Builds result for the merged Git SHA, then verify the live site. A green dry run or preview does not mean production was updated.

## Runtime configuration

- Bind `ASSETS` and `HYPERDRIVE` as defined in [`wrangler.jsonc`](../wrangler.jsonc). The production Worker does not fall back to `DATABASE_URL`.
- Configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `APP_URL` for the deployment. Keep `SUPABASE_SECRET_KEY` server-only. The browser receives only the public Supabase URL and publishable key.
- For the Node entry point and schema setup, configure `DATABASE_URL`. Do not use the `:6543` transaction pooler. Run `pnpm db:setup` only against the intended database. The `--reset` option drops application tables.
- Check `GET /api/health` and then `GET /api/public/config`. Liveness does not prove that the database, media ingestion, checkout, or publishing works. See [Deployment availability](business-rules.md#deployment-availability) for the current capability gates.
- Use `TEST_DATABASE_URL` for the local integration and browser suites. For `pnpm test:live`, set `DATABASE_URL` and Supabase settings to an isolated project. The live smoke test applies schema and creates a temporary identity. Never point it at production.
