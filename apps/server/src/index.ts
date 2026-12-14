import { buildApp } from "./app";
import path from "node:path";
import { MemoryAuditLog } from "./audit/log";
import { PdfConverter } from "./files/convert";
import { FileStore } from "./files/store";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";

const logLevel = process.env.LOG_LEVEL ?? "info";
const bus = new EventBus(new MemoryEventStore()); // SQLite in Stage 09
const stack = await createSandboxStack(process.env, { log: (m) => console.log(m) });
stack.manager.startGc();
const files = new FileStore(path.resolve(process.env.DATA_DIR ?? "./data", "files"));
const converter = new PdfConverter();
if (!converter.available) console.log("Office previews off: LibreOffice not found (set SOFFICE_PATH).");
const sessions = new SessionService({
  files,
  sessions: new MemorySessionStore(),
  bus,
  sandboxes: stack.manager,
  audit: new MemoryAuditLog(), // SQLite in Stage 09
  model: process.env.MODEL_MAIN || undefined,
  log: (m) => console.log(m),
});

const app = await buildApp({ logger: { level: logLevel } }, { sessions, bus, files, converter });
const port = Number(process.env.PORT ?? 8787);

try {
  await app.listen({ port, host: process.env.HOST ?? "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

let closing = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (closing) process.exit(1);
    closing = true;
    app.log.info(`${sig}: shutting down`);
    await app.close();
    await sessions.shutdown();
    await stack.close();
    process.exit(0);
  });
}
