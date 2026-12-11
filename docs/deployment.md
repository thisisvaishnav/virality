# Virality deployment

- **Validation:** GitHub Actions runs once per pull request update targeting `main` and again after a push to `main`. A newer pull request commit supersedes an older check.
- **Production:** Cloudflare Workers Builds owns production deployment from `main`. Keep the repository root, build command `pnpm build`, and production deploy command `pnpm deploy` in the Worker’s Build settings.
- **Worker check:** CI bundles the Worker and built assets with Wrangler's dry run. It does not upload or deploy, use production credentials, or check runtime services.
- **Previews:** Use a separate Cloudflare preview configuration with isolated credentials and bindings if previews are needed. Don't target the production Worker from a preview command.
- **Vercel:** Not part of the repository’s GitHub Actions. A Vercel status or deployment originates from the Vercel project’s Git connection, which can be disconnected in that project’s Settings → Git without uninstalling the account-wide app.
- **Check a rollout:** Open the Cloudflare Workers Builds result for the merged Git SHA, then verify the live site. A green dry run or preview does not mean production was updated.
