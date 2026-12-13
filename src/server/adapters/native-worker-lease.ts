import type { PgSql } from "../db/pg-client.js";

const nativeLeaseKey = 821019247;

/** The release owns the dedicated direct PostgreSQL connection until work stops. */
export async function acquireNativeWorkerLease(sql: PgSql) {
  const session = await sql.reserve();
  try {
    const [lease] = await session<Array<{ locked: boolean; pid: number }>>`
      SELECT pg_try_advisory_lock(${nativeLeaseKey}::bigint) AS locked, pg_backend_pid() AS pid
    `;
    if (!lease?.locked) throw new Error("Another native media worker already holds the database lease.");
    return {
      async verify() {
        const [state] = await session<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        if (state?.pid !== lease.pid) throw new Error("Native media worker lost its database lease.");
      },
      async release() {
        try { await session`SELECT pg_advisory_unlock(${nativeLeaseKey}::bigint)`; }
        finally { session.release(); }
      }
    };
  } catch (error) {
    session.release();
    throw error;
  }
}
