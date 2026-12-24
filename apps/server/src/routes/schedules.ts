import type { FastifyInstance } from "fastify";
import { PushSubscriptionInput, ScheduleInput, SchedulePatch, type Schedule } from "@sf/shared";
import type { ScheduleService } from "../scheduler/service";
import type { PushStore } from "../scheduler/store";
import { parse } from "./validate";

type P = { Params: { id: string } };

export interface ScheduleRouteServices {
  schedules: ScheduleService;
  /** Web push, when set up: the key browsers subscribe with, and where subscriptions are kept. */
  push?: { publicKey: string; store: PushStore };
  /** Which notification channels the server can send on, for the form. */
  channels: { email: boolean; push: boolean };
}

/** Scheduled tasks and the notifications they send. */
export function scheduleRoutes(app: FastifyInstance, o: ScheduleRouteServices) {
  app.get("/schedules", async (req): Promise<{ items: Schedule[]; channels: { email: boolean; push: boolean } }> => ({
    items: await o.schedules.list(req.userId),
    channels: o.channels,
  }));
  app.get<P>("/schedules/:id", async (req) => o.schedules.get(req.userId, req.params.id));
  app.post("/schedules", { bodyLimit: 16 * 1024 }, async (req, reply) => reply.code(201).send(await o.schedules.create(req.userId, parse(ScheduleInput, req.body))));
  app.patch<P>("/schedules/:id", { bodyLimit: 16 * 1024 }, async (req) => o.schedules.update(req.userId, req.params.id, parse(SchedulePatch, req.body)));
  app.delete<P>("/schedules/:id", async (req, reply) => {
    await o.schedules.delete(req.userId, req.params.id);
    return reply.code(204).send();
  });
  app.post<P>("/schedules/:id/run", async (req, reply) => reply.code(202).send({ sessionId: await o.schedules.runNow(req.userId, req.params.id) }));

  app.get("/notifications/push-key", async (_req, reply) => (o.push ? { publicKey: o.push.publicKey } : reply.code(404).send({ error: { code: "not_found", message: "Push notifications aren't set up." } })));
  app.post("/notifications/push-subscriptions", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    if (!o.push) return reply.code(404).send({ error: { code: "not_found", message: "Push notifications aren't set up." } });
    o.push.store.save(req.userId, parse(PushSubscriptionInput, req.body));
    return reply.code(204).send();
  });
  app.delete<{ Body: { endpoint?: string } }>("/notifications/push-subscriptions", async (req, reply) => {
    const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
    // Only the subscriber's own.
    if (o.push && o.push.store.list(req.userId).some((s) => s.endpoint === endpoint)) o.push.store.remove(endpoint);
    return reply.code(204).send();
  });
}
