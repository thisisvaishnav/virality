# Hosted publisher canary

This opt-in applies only to the native Linux app in hosted production mode. It does not activate clipping on the Cloudflare Worker or enable the direct YouTube catalog. The example shape below contains no deployable credentials.

- Keep the existing hosted DB, TLS, Supabase, native tools and worker lease configuration.
- Set `VIRALITY_ENABLE_HOSTED_PUBLISHER_CANARY=1`.
- Set `VIRALITY_PUBLISHER_DESCRIPTOR_BASE` to the fixed HTTPS descriptor directory of a rights-holding publisher you control or trust. Do not set `VIRALITY_AUTHORIZED_YOUTUBE_CATALOG`.
- Set `VIRALITY_PUBLISHER_CANARY_ACCOUNT_ID` to the existing account UUID and `VIRALITY_PUBLISHER_CANARY_OWNER_AUTH_ID` to the matching confirmed Supabase owner UUID. Do not use a shared account. A pending invite or active seat also blocks the canary.
- This accepts the publisher's exact descriptor URL or a YouTube watch/share link whose video ID resolves to a descriptor under the configured publisher directory. The worker does not contact YouTube; the descriptor must match the video ID and declare unexpired commercial clip rights. It supplies bounded media from the trusted origin.
- Signed-in Configure probes the account capability privately. Onboarding should test three sessions: unauthenticated (no import), unrelated owner/seat (no import), and the configured confirmed owner (publisher import only). Auth, usage accounting, workspace ownership, and export limits are unchanged.
- Remove the opt-in and publisher base and restart the native app to turn it off. Re-evaluate pending canary jobs before re-enabling. The change itself does not provision an account, publish media, or connect a host.
