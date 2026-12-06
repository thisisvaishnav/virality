import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

describe("Postgres transaction rollback and external identity compensation", () => {
  let harness: PgAppHarness | undefined;

  function getHarness(): PgAppHarness {
    if (!harness) {
      throw new Error("Postgres app harness was not initialized.");
    }
    return harness;
  }

  beforeEach(async () => {
    harness = await createPgAppHarness();
  });

  afterEach(async () => {
    if (harness) {
      harness.instance.close();
      await harness.ctx.cleanup();
      harness = undefined;
    }
  });

  it("rolls back a failed seat insert and removes the invited Supabase identity", async () => {
    const currentHarness = getHarness();
    const owner = await bootstrapPgOwner(currentHarness, "tx.addseat@example.com");
    await currentHarness.ctx.sql`
      UPDATE accounts SET plan = 'agency' WHERE id = ${owner.userId}
    `;
    await currentHarness.ctx.sql.unsafe(`
      CREATE FUNCTION reject_test_seat_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.email = 'trigger.fail@example.com' THEN
          RAISE EXCEPTION 'forced_seat_insert_failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await currentHarness.ctx.sql.unsafe(`
      CREATE TRIGGER reject_test_seat_insert
      BEFORE INSERT ON account_seats
      FOR EACH ROW EXECUTE FUNCTION reject_test_seat_insert()
    `);

    const response = await currentHarness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...owner.headers
      },
      body: JSON.stringify({ email: "trigger.fail@example.com", name: "Trigger Fail" })
    });
    expect(response.status).toBe(500);

    const seats = await currentHarness.ctx.sql`
      SELECT id FROM account_seats
      WHERE account_id = ${owner.userId} AND email = 'trigger.fail@example.com'
    `;
    expect(seats).toHaveLength(0);

    const invitedIdentity = currentHarness.authAdmin.invites.find(
      (invite) => invite.email === "trigger.fail@example.com"
    );
    expect(invitedIdentity).toBeDefined();
    expect(await currentHarness.authAdmin.findUserByEmail("trigger.fail@example.com")).toBeNull();
    const authRows = await currentHarness.ctx.sql`
      SELECT id FROM auth.users WHERE id = ${invitedIdentity!.userId}
    `;
    expect(authRows).toHaveLength(0);
  });

  it("rolls back ledger and account plan changes when a Postgres trigger rejects the plan update", async () => {
    const currentHarness = getHarness();
    const owner = await bootstrapPgOwner(currentHarness, "tx.billing@example.com");
    const beforeLedger = await currentHarness.ctx.sql`
      SELECT COUNT(*)::int AS count FROM minute_ledger WHERE account_id = ${owner.userId}
    `;
    await currentHarness.ctx.sql.unsafe(`
      CREATE FUNCTION reject_test_plan_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.plan = 'pro' THEN
          RAISE EXCEPTION 'forced_plan_change_failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await currentHarness.ctx.sql.unsafe(`
      CREATE TRIGGER reject_test_plan_change
      BEFORE UPDATE OF plan ON accounts
      FOR EACH ROW EXECUTE FUNCTION reject_test_plan_change()
    `);

    await expect(
      currentHarness.instance.services.billingService.checkoutPlan({
        userId: owner.userId,
        plan: "pro",
        interval: "monthly"
      })
    ).rejects.toThrow("forced_plan_change_failure");

    const [account] = await currentHarness.ctx.sql<Array<{ plan: string }>>`
      SELECT plan FROM accounts WHERE id = ${owner.userId}
    `;
    expect(account?.plan).toBe("free_trial");

    const afterLedger = await currentHarness.ctx.sql`
      SELECT COUNT(*)::int AS count FROM minute_ledger WHERE account_id = ${owner.userId}
    `;
    expect(afterLedger[0]?.count).toBe(beforeLedger[0]?.count);
  });
});
