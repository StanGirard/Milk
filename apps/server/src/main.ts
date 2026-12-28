import { once } from "node:events";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { Pool } from "pg";
import { startJobs } from "./jobs/runner.js";
import { migrate } from "./base/index.js";
import { compose } from "./composition/app.js";
import { configuration } from "./composition/config.js";
import { startData, type DataService } from "./data/index.js";

async function main() {
  const config = configuration(process.env);
  const { databaseUrl, postgrestBin, secret, port } = config;
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => console.error("Database connection lost"));
  let data: DataService | undefined;
  let stopJobs: ReturnType<typeof startJobs> | undefined;
  const server = createServer();
  const stopped = new AbortController();
  const stop = () => stopped.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await migrate(pool);
    if (stopped.signal.aborted) return;
    data = await startData({ pool, databaseUrl, postgrestBin, secret });
    if (stopped.signal.aborted) return;
    const app = compose(config, pool, data);
    server.on("request", getRequestListener(app.fetch, {
      errorHandler: () => Response.json({ error: { code: "INVALID_REQUEST", message: "Invalid request" } },
        { status: 400 }),
    }));
    // Node's unspecified host supports IPv6 and IPv4 behind the public proxy.
    server.listen(port);
    await once(server, "listening");
    stopJobs = startJobs(pool);
    console.info("Milk ready");
    if (!stopped.signal.aborted) await once(stopped.signal, "abort");
  } finally {
    data?.stopWatching();
    await stopJobs?.();
    if (server.listening) {
      const timer = setTimeout(() => server.closeAllConnections(), 10_000);
      await new Promise<void>(resolve => server.close(() => resolve()));
      clearTimeout(timer);
    }
    try {
      await data?.close();
    } finally {
      await pool.end();
    }
  }
}

main().catch(() => {
  console.error("Milk server failed. Check configuration, database and PostgREST.");
  process.exitCode = 1;
});
