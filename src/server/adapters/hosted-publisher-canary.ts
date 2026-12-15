import { isOwnerActor, type SessionActorDto } from "../../shared/types.js";
import { isUuid, type PgSql } from "../db/pg-client.js";

interface CanaryIdentity {
  accountId: string;
  ownerAuthUserId: string;
}

export function getHostedPublisherCanary(mode: string, env: Record<string, string | undefined>): CanaryIdentity | undefined {
  if (env.VIRALITY_ENABLE_HOSTED_PUBLISHER_CANARY !== "1") return undefined;
  const accountId = env.VIRALITY_PUBLISHER_CANARY_ACCOUNT_ID;
  const ownerAuthUserId = env.VIRALITY_PUBLISHER_CANARY_OWNER_AUTH_ID;
  if (mode !== "hosted" || env.NODE_ENV !== "production" || !env.VIRALITY_PUBLISHER_DESCRIPTOR_BASE ||
      env.VIRALITY_AUTHORIZED_YOUTUBE_CATALOG || !accountId || !ownerAuthUserId ||
      !isUuid(accountId) || !isUuid(ownerAuthUserId)) {
    throw new Error("The hosted publisher canary requires production hosted mode, a trusted publisher base, and both owner identity IDs.");
  }
  return { accountId: accountId.toLowerCase(), ownerAuthUserId: ownerAuthUserId.toLowerCase() };
}

/** The worker rechecks the solo account at every durable source resolution, including recovery. */
export function createPublisherCanaryScope(pg: PgSql, identity: CanaryIdentity) {
  async function allowsAccount(accountId?: string): Promise<boolean> {
    if (accountId !== identity.accountId) return false;
    const [row] = await pg<{ allowed: boolean }[]>`
      SELECT true AS allowed FROM accounts a
      JOIN auth.users u ON u.id = a.owner_auth_user_id
      WHERE a.id = ${identity.accountId} AND a.owner_auth_user_id = ${identity.ownerAuthUserId}
        AND u.email_confirmed_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM account_seats s WHERE s.account_id = a.id AND s.status IN ('invited', 'active')
        )
    `;
    return row?.allowed === true;
  }
  return {
    allowsAccount,
    allowsActor: async (actor: SessionActorDto, authUserId: string) =>
      isOwnerActor(actor) && actor.authUserId === identity.ownerAuthUserId &&
      authUserId === identity.ownerAuthUserId && await allowsAccount(actor.userId)
  };
}

export type PublisherCanaryScope = ReturnType<typeof createPublisherCanaryScope>;
