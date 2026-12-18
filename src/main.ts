import "dotenv/config";
import { compose } from "./app.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./observability/log.js";

const config = loadConfig(process.env);
const log = createLogger(config.LOG_LEVEL);
const app = compose(config, { log, fastifyLog: { level: config.LOG_LEVEL } });
await app.app.listen({ port: config.PORT, host: config.HOST });
app.startLoop();
log.info({ telephony: config.TELEPHONY, port: config.PORT }, "server started; scheduler ticking every 30 s");

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, "shutting down");
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        log.error({ err: err instanceof Error ? err.message : "error" }, "shutdown failed");
        process.exit(1);
      },
    );
  });
}
