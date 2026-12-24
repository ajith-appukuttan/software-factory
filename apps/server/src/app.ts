import Fastify, { type FastifyServerOptions } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import type { HealthRes } from "@sf/shared";
import type { EventBus } from "./events/bus";
import { PdfConverter } from "./files/convert";
import type { FileStore } from "./files/store";
import { fileRoutes } from "./routes/files";
import { connectionRoutes } from "./routes/connections";
import { browserRoutes } from "./routes/browser";
import { scheduleRoutes, type ScheduleRouteServices } from "./routes/schedules";
import type { Connections } from "./connectors/connections";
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
  files?: FileStore;
  converter?: PdfConverter;
  /** Connected apps (Stage 12), with where to send people after signing in. */
  connections?: { connections: Connections; appUrl: string; onChange?: (userId: string, id: string) => void };
  /** Scheduled tasks and notifications (Stage 15). */
  schedules?: ScheduleRouteServices;
}

/** Builds the API app without starting it, so tests can use app.inject(). */
export async function buildApp(opts: FastifyServerOptions = {}, services?: AppServices) {
  // On shutdown, close every connection: a slow download or a stuck client must not hold up a restart.
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024, forceCloseConnections: true, ...opts });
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
    await app.register(multipart);
    await app.register(async (scope) => {
      sessionRoutes(scope, services);
      streamRoutes(scope, services);
      browserRoutes(scope, services);
      if (services.connections) connectionRoutes(scope, services.connections);
      if (services.schedules) scheduleRoutes(scope, services.schedules);
      if (services.files) fileRoutes(scope, { sessions: services.sessions, files: services.files, converter: services.converter ?? new PdfConverter() });
    });
  }
  return app;
}
