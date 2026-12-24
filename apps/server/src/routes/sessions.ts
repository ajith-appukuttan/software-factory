import type { FastifyInstance } from "fastify";
import {
  AnswerReq, ApprovalReq, CreateSessionReq, ListEventsQuery, RenameSessionReq, SendMessageReq,
  type ListEventsRes, type ListSessionsRes, type SessionDetail, type SessionSummary,
} from "@sf/shared";
import type { EventBus } from "../events/bus";
import type { SessionService } from "../sessions/service";
import type { SessionRecord } from "../sessions/store";
import { parse } from "./validate";

const summary = (s: SessionRecord): SessionSummary => ({ id: s.id, title: s.title, status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt, ...(s.scheduleId ? { scheduleId: s.scheduleId } : {}) });

export function sessionRoutes(app: FastifyInstance, deps: { sessions: SessionService; bus: EventBus }) {
  const { sessions, bus } = deps;
  type P = { Params: { id: string } };

  app.post("/sessions", async (req, reply) => {
    const body = parse(CreateSessionReq, req.body);
    const s = await sessions.create(req.userId, body.title);
    return reply.code(201).send(summary(s));
  });

  app.get("/sessions", async (req): Promise<ListSessionsRes> => ({ items: (await sessions.list(req.userId)).map(summary) }));

  app.get<P>("/sessions/:id", async (req): Promise<SessionDetail> => sessions.detail(req.userId, req.params.id));

  app.patch<P>("/sessions/:id", async (req) => summary(await sessions.rename(req.userId, req.params.id, parse(RenameSessionReq, req.body).title)));

  app.delete<P>("/sessions/:id", async (req, reply) => {
    await sessions.delete(req.userId, req.params.id);
    return reply.code(204).send();
  });

  app.get<P>("/sessions/:id/events", async (req): Promise<ListEventsRes> => {
    await sessions.require(req.userId, req.params.id);
    const q = parse(ListEventsQuery, req.query);
    return { items: await bus.replay(req.params.id, q.after, q.limit) };
  });

  app.post<P>("/sessions/:id/messages", async (req, reply) => {
    await sessions.send(req.userId, req.params.id, parse(SendMessageReq, req.body));
    return reply.code(202).send({ ok: true });
  });

  app.post<P>("/sessions/:id/stop", async (req, reply) => {
    await sessions.stop(req.userId, req.params.id);
    return reply.code(202).send({ ok: true });
  });

  app.post<{ Params: { id: string; approvalId: string } }>("/sessions/:id/approvals/:approvalId", async (req, reply) => {
    await sessions.approve(req.userId, req.params.id, req.params.approvalId, parse(ApprovalReq, req.body).allow);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string; questionId: string } }>("/sessions/:id/answers/:questionId", async (req, reply) => {
    await sessions.answer(req.userId, req.params.id, req.params.questionId, parse(AnswerReq, req.body).answers);
    return reply.code(204).send();
  });
}
