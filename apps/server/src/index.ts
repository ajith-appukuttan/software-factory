import { buildApp } from "./app";

const app = await buildApp({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
const port = Number(process.env.PORT ?? 8787);

try {
  await app.listen({ port, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
