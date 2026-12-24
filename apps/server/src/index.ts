import { buildApp } from "./app";
import path from "node:path";
import { openDb } from "./db";
import { SqliteAuditLog, SqliteEventStore, SqliteFileIndex, SqliteSessionStore } from "./db/stores";
import { PdfConverter } from "./files/convert";
import { FileStore } from "./files/store";
import { EventBus } from "./events/bus";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { modelTitler } from "./sessions/title";
import { BraveSearch, WebFetcher, WebTools } from "@sf/webtools";
import { override } from "./hostToolsOverride";
import { TokenCipher } from "./crypto/tokens";
import { Connections } from "./connectors/connections";
import { McpGateway } from "./connectors/gateway";
import { connectorsFromEnv } from "./connectors/registry";
import { loadVapidKeys, Notifier, ResendEmail, WebPush } from "./notify";
import { ScheduleService } from "./scheduler/service";
import { SqlitePushStore, SqliteScheduleStore } from "./scheduler/store";

const logLevel = process.env.LOG_LEVEL ?? "info";
const dataDir = path.resolve(process.env.DATA_DIR ?? "./data");
const db = openDb(path.join(dataDir, "app.db"));
const bus = new EventBus(new SqliteEventStore(db));
const stack = await createSandboxStack(process.env, { log: (m) => console.log(m), browserProxy: override.browserProxy });
const files = new FileStore(path.join(dataDir, "files"), new SqliteFileIndex(db));
const converter = new PdfConverter();
if (!converter.available) console.log("Office previews off: LibreOffice not found (set SOFFICE_PATH).");
const apiKey = process.env.ANTHROPIC_API_KEY;
// Web search and fetch run here, on the host: the sandbox never gets internet access for them.
const fetcher = new WebFetcher();
const webTools = process.env.WEB_TOOLS === "off" ? undefined : new WebTools({
  fetcher,
  search: process.env.BRAVE_API_KEY ? new BraveSearch(process.env.BRAVE_API_KEY) : undefined,
});
console.log(webTools ? `Web tools: ${webTools.available().join(", ")}${process.env.BRAVE_API_KEY ? "" : " (set BRAVE_API_KEY for web_search)"}` : "Web tools off.");
// The person's apps (Stage 12): tokens encrypted at rest, used only here, never in a sandbox.
const appUrl = process.env.APP_URL || "http://localhost:5173";
const connections = new Connections({
  db,
  cipher: TokenCipher.fromEnv(process.env, dataDir, (m) => console.log(m)),
  connectors: override.connectors ?? connectorsFromEnv(process.env),
  redirectBase: process.env.PUBLIC_API_URL || `${appUrl}/api`,
  appUrl,
});
const gateway = new McpGateway({ connections, log: (m) => console.log(m) });
console.log(`Apps people can connect: ${connections.connectors.map((c) => c.name).join(", ") || "none"}`);

const sessionStore = new SqliteSessionStore(db);
const sessions = new SessionService({
  files,
  sessions: sessionStore,
  bus,
  sandboxes: stack.manager,
  audit: new SqliteAuditLog(db),
  hostTools: override.hostTools ?? webTools,
  connectors: { connections, gateway },
  browser: stack.browser,
  subagents: {
    enabled: process.env.SUBAGENTS !== "off",
    ...(process.env.MODEL_FAST ? { fastModel: process.env.MODEL_FAST } : {}),
    ...(Number(process.env.SUBAGENT_TOKEN_BUDGET) > 0 ? { tokenBudget: Math.floor(Number(process.env.SUBAGENT_TOKEN_BUDGET)) } : {}),
  },
  model: process.env.MODEL_MAIN || undefined,
  titler: apiKey
    ? modelTitler({ apiKey, model: process.env.MODEL_FAST || "claude-haiku-5-5", baseUrl: process.env.RELAY_UPSTREAM || undefined })
    : undefined,
  log: (m) => console.log(m),
});

// Scheduled tasks (Stage 15) and the notifications their runs send.
const pushStore = new SqlitePushStore(db);
const webPush = new WebPush({ store: pushStore, keys: loadVapidKeys(process.env, dataDir), subject: process.env.VAPID_SUBJECT || "mailto:notifications@localhost" });
const email = process.env.RESEND_API_KEY && process.env.NOTIFY_EMAIL_FROM && process.env.NOTIFY_EMAIL_TO
  ? new ResendEmail({ apiKey: process.env.RESEND_API_KEY, from: process.env.NOTIFY_EMAIL_FROM, to: () => process.env.NOTIFY_EMAIL_TO, appUrl })
  : undefined;
const notifier = new Notifier({ email, push: webPush, log: (m) => console.log(m) });
const schedules = process.env.SCHEDULES === "off"
  ? undefined
  : new ScheduleService({
      store: new SqliteScheduleStore(db), sessions, sessionStore, bus, notifier,
      ...(Number(process.env.SCHEDULE_MIN_INTERVAL_MIN) > 0 ? { minIntervalMin: Number(process.env.SCHEDULE_MIN_INTERVAL_MIN) } : {}),
      ...(Number(process.env.SCHEDULE_MONTHLY_RUNS) > 0 ? { monthlyCap: Number(process.env.SCHEDULE_MONTHLY_RUNS) } : {}),
      log: (m) => console.log(m),
    });
if (schedules) sessions.setScheduling(schedules);

// Anything left from the previous process: its sandboxes are orphaned and its runs interrupted.
await stack.manager.removeStale();
const interrupted = await sessions.recover();
if (interrupted.length) console.log(`marked ${interrupted.length} session(s) interrupted by the restart`);
stack.manager.startGc();
schedules?.start();

const app = await buildApp({ logger: { level: logLevel } }, {
  sessions, bus, files, converter,
  connections: { connections, appUrl, onChange: (userId, id) => gateway.forget(userId, id) },
  ...(schedules ? { schedules: { schedules, push: { publicKey: webPush.publicKey, store: pushStore }, channels: notifier.channels } } : {}),
});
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
    schedules?.stop();
    await app.close();
    await sessions.shutdown();
    await stack.close();
    await fetcher.close();
    await gateway.close();
    db.close();
    process.exit(0);
  });
}
