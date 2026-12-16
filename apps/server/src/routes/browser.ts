import type { FastifyInstance } from "fastify";
import { TakeoverInput } from "@sf/shared";
import type { SessionService } from "../sessions/service";
import { parse } from "./validate";

type P = { Params: { id: string } };

/**
 * The sandbox browser (Stage 13): the latest screen, and taking over. Input is accepted only while the
 * agent has handed the browser to the person; it goes straight to the browser and is never stored.
 */
export function browserRoutes(app: FastifyInstance, deps: { sessions: SessionService }) {
  const { sessions } = deps;

  app.get<P>("/sessions/:id/browser/frame", async (req, reply) => {
    const f = await sessions.browserFrame(req.userId, req.params.id);
    if (!f) return reply.code(204).send();
    return f;
  });

  app.post<P>("/sessions/:id/browser/input", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    await sessions.browserInput(req.userId, req.params.id, parse(TakeoverInput, req.body));
    return reply.code(204).send();
  });

  app.post<P>("/sessions/:id/browser/done", async (req, reply) => {
    await sessions.browserDone(req.userId, req.params.id);
    return reply.code(204).send();
  });
}
