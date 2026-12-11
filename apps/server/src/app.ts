import Fastify, { type FastifyServerOptions } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { HealthRes } from "@sf/shared";
import type { EventBus } from "./events/bus";
import { sessionRoutes } from "./routes/sessions";
import { streamRoutes } from "./routes/stream";
import { errorHandler } from "./routes/validate";
import type { SessionService } from "./sessions/service";

export const VERSION = "0.0.0";

declare module "fastify" {
  interface FastifyRequest {
    userId: string;
  }
}

export interface AppServices {
  sessions: SessionService;
  bus: EventBus;
}

/** Builds the API app without starting it, so tests can use app.inject(). */
export async function buildApp(opts: FastifyServerOptions = {}, services?: AppServices) {
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024, ...opts });
  await app.register(cors, { origin: process.env.WEB_ORIGIN ?? true });
  app.setErrorHandler(errorHandler);

  // Until sign-in (Stage 16) there is one local user.
  app.decorateRequest("userId", "");
  app.addHook("onRequest", async (req) => {
    req.userId = "local";
  });

  app.get("/health", async (): Promise<HealthRes> => ({ ok: true, version: VERSION }));

  if (services) {
    await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
    await app.register(async (scope) => {
      sessionRoutes(scope, services);
      streamRoutes(scope, services);
    });
  }
  return app;
}
