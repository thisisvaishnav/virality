import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadDotEnv } from "./db/env.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const dbPath = process.env.VIRALITY_DB_PATH ?? "./virality.sqlite";

const instance = createApp({ dbPath });

serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1"
});
