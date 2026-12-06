import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { getDatabaseUrl, loadDotEnv } from "./db/env.js";
import { createPgClient } from "./db/pg-client.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const dbPath = process.env.VIRALITY_DB_PATH ?? "./virality.sqlite";
const pg = process.env.DATABASE_URL?.trim() ? createPgClient(getDatabaseUrl()) : undefined;

const instance = createApp({ dbPath, pg });

serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1"
});
