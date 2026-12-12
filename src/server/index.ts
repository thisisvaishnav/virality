import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { getDatabaseUrl, loadDotEnv } from "./db/env.js";
import { createPgClient } from "./db/pg-client.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const pg = createPgClient(getDatabaseUrl());

const instance = createApp({ pg });

serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1"
});
