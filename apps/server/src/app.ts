import Fastify, { type FastifyServerOptions } from "fastify";
import cors from "@fastify/cors";
import type { HealthRes } from "@sf/shared";

export const VERSION = "0.0.0";

/** Builds the API app without starting it, so tests can use app.inject(). */
export async function buildApp(opts: FastifyServerOptions = {}) {
  const app = Fastify(opts);
  await app.register(cors, { origin: process.env.WEB_ORIGIN ?? true });

  app.get("/health", async (): Promise<HealthRes> => ({ ok: true, version: VERSION }));

  return app;
}
