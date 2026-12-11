import { randomBytes } from "node:crypto";
import { Question, type AgentEvent, type SendMessageReq, type SessionDetail, type SessionStatus } from "@sf/shared";
import type { EventBus } from "../events/bus";
import { TextBatcher } from "../events/textBatcher";
import type { Sandbox, SandboxManager } from "../sandbox";
import { NotFoundError } from "./errors";
import type { SessionRecord, SessionStore } from "./store";

export type Decision = { allow: true; updatedInput?: Record<string, unknown> } | { allow: false; message: string };

/** Decides tool calls other than questions. Stage 06 replaces the default with the permission engine. */
export type PermissionHandler = (req: { sessionId: string; tool: string; input: Record<string, unknown> }) => Promise<Decision>;

/** Until Stage 06: everything runs inside the sandbox, so allow it. */
export const allowAll: PermissionHandler = async () => ({ allow: true });

export interface SessionServiceOptions {
  sessions: SessionStore;
  bus: EventBus;
  sandboxes: SandboxManager;
  permissions?: PermissionHandler;
  model?: string;
  textBatchMs?: number;
  log?: (m: string) => void;
}

interface PendingQuestion {
  input: Record<string, unknown>;
  resolve: (d: Decision) => void;
}

/** What the service keeps per session while its sandbox is up. */
interface Live {
  sandbox: Sandbox;
  /** A start message has been sent to this sandbox (later turns are follow-ups). */
  started: boolean;
  running: boolean;
  batcher: TextBatcher;
  questions: Map<string, PendingQuestion>;
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url").replace(/[^A-Za-z0-9]/g, "x")}`;

/**
 * Sessions: their metadata, their event stream, and the conversation with their sandbox.
 * Every change the UI should see goes through the bus as an event.
 */
export class SessionService {
  private live = new Map<string, Live>();
  private locks = new Map<string, Promise<unknown>>();
  private readonly log: (m: string) => void;

  constructor(private readonly o: SessionServiceOptions) {
    this.log = o.log ?? (() => {});
  }

  // ---- metadata -------------------------------------------------------------

  async create(userId: string, title?: string): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const s: SessionRecord = { id: newId("s"), userId, title: title ?? null, status: "idle", createdAt: now, updatedAt: now, sdkSessionId: null };
    await this.o.sessions.insert(s);
    return s;
  }

  list(userId: string) {
    return this.o.sessions.list(userId);
  }

  /** The session if it exists and belongs to userId; otherwise NotFound (never "forbidden", to avoid leaking ids). */
  async require(userId: string, id: string): Promise<SessionRecord> {
    const s = await this.o.sessions.get(id);
    if (!s || s.userId !== userId) throw new NotFoundError("session");
    return s;
  }

  async detail(userId: string, id: string): Promise<SessionDetail> {
    const s = await this.require(userId, id);
    return {
      id: s.id, title: s.title, status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt,
      lastSeq: await this.o.bus.lastSeq(id),
      pendingQuestions: [...(this.live.get(id)?.questions.keys() ?? [])],
    };
  }

  async rename(userId: string, id: string, title: string) {
    await this.require(userId, id);
    const s = await this.o.sessions.update(id, { title });
    await this.o.bus.publish(id, { type: "session_updated", title });
    return s!;
  }

  async delete(userId: string, id: string) {
    await this.require(userId, id);
    const live = this.live.get(id);
    if (live) this.denyQuestions(live, "The session was deleted.");
    this.live.delete(id);
    await this.o.sandboxes.destroy(id);
    await this.o.bus.forget(id);
    await this.o.sessions.delete(id);
  }

  // ---- conversation ---------------------------------------------------------

  /** Adds a user message. Starts the agent, or queues the message as a follow-up if it's working. */
  send(userId: string, id: string, req: SendMessageReq): Promise<void> {
    return this.withLock(id, async () => {
      const s = await this.require(userId, id);
      await this.o.bus.publish(id, { type: "user_message", id: newId("m"), text: req.text, attachments: req.attachments });
      const live = await this.ensureLive(id);
      this.o.sandboxes.touch(id);

      if (live.running) {
        live.sandbox.conn.send({ t: "message", text: req.text });
        return;
      }
      live.running = true;
      await this.setStatus(id, "running");
      if (!live.started) {
        live.started = true;
        live.sandbox.conn.send({ t: "start", prompt: req.text, resume: s.sdkSessionId ?? undefined, config: { model: this.o.model } });
      } else {
        live.sandbox.conn.send({ t: "message", text: req.text });
      }
    });
  }

  async stop(userId: string, id: string) {
    await this.require(userId, id);
    const live = this.live.get(id);
    if (!live?.running) return;
    this.denyQuestions(live, "The run was stopped.");
    live.sandbox.conn.send({ t: "stop" });
  }

  /** Answers a question the agent asked with AskUserQuestion. */
  async answer(userId: string, id: string, questionId: string, answers: Record<string, string>) {
    await this.require(userId, id);
    const live = this.live.get(id);
    const q = live?.questions.get(questionId);
    if (!live || !q) throw new NotFoundError("question");
    live.questions.delete(questionId);
    await this.o.bus.publish(id, { type: "question_answered", id: questionId, answers });
    if (live.questions.size === 0) await this.setStatus(id, "running");
    q.resolve({ allow: true, updatedInput: { ...q.input, answers } });
  }

  async shutdown() {
    for (const [id, live] of this.live) {
      this.denyQuestions(live, "The server is shutting down.");
      live.batcher.flush();
      this.live.delete(id);
    }
  }

  // ---- internals ------------------------------------------------------------

  private async ensureLive(id: string): Promise<Live> {
    // The manager owns sandbox lifetimes (it may have stopped an idle one), so ask it for
    // the current sandbox and only reuse our state if it's the same one.
    const sandbox = await this.o.sandboxes.get(id);
    const existing = this.live.get(id);
    if (existing && existing.sandbox === sandbox && !sandbox.conn.isClosed) return existing;
    const live: Live = {
      sandbox,
      started: false,
      running: false,
      batcher: new TextBatcher((ev) => void this.o.bus.publish(id, ev), this.o.textBatchMs),
      questions: new Map(),
    };
    this.live.set(id, live);
    void this.readRunner(id, live);
    return live;
  }

  /** Reads everything the runner says until its connection closes. */
  private async readRunner(id: string, live: Live) {
    try {
      for await (const m of live.sandbox.conn.messages()) {
        this.o.sandboxes.touch(id);
        switch (m.t) {
          case "event":
            // The service owns the session status; the agent's own status events are not forwarded.
            if (m.event.type !== "status") live.batcher.push(m.event as AgentEvent);
            break;
          case "sdk_session":
            await this.o.sessions.update(id, { sdkSessionId: m.sdkSessionId });
            break;
          case "permission_request":
            void this.decide(id, live, m.reqId, m.tool, m.input);
            break;
          case "exit":
            live.batcher.flush();
            live.running = false;
            this.denyQuestions(live, "The run ended.");
            await this.setStatus(id, m.reason === "done" ? "done" : m.reason === "stopped" ? "idle" : "error", m.error);
            break;
          case "ready":
            break;
        }
      }
    } catch (err) {
      this.log(`[${id}] runner read failed: ${err instanceof Error ? err.message : err}`);
    }
    // The runner is gone (stopped for being idle, crashed, or deleted).
    live.batcher.flush();
    this.denyQuestions(live, "The sandbox stopped.");
    if (this.live.get(id) === live) this.live.delete(id);
    if (live.running) {
      live.running = false;
      if (await this.o.sessions.get(id)) await this.setStatus(id, "error", "The sandbox stopped unexpectedly.");
    }
  }

  private async decide(id: string, live: Live, reqId: string, tool: string, input: Record<string, unknown>) {
    let d: Decision;
    try {
      d = tool === "AskUserQuestion" ? await this.askUser(id, live, reqId, input) : await (this.o.permissions ?? allowAll)({ sessionId: id, tool, input });
    } catch (err) {
      d = { allow: false, message: `Permission check failed: ${err instanceof Error ? err.message : err}` };
    }
    if (live.sandbox.conn.isClosed) return;
    try {
      live.sandbox.conn.send(
        d.allow ? { t: "permission_result", reqId, allow: true, updatedInput: d.updatedInput } : { t: "permission_result", reqId, allow: false, message: d.message },
      );
    } catch (err) {
      this.log(`[${id}] could not send permission result: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async askUser(id: string, live: Live, qid: string, input: Record<string, unknown>): Promise<Decision> {
    const parsed = Question.array().safeParse(input.questions);
    if (!parsed.success || parsed.data.length === 0) return { allow: false, message: "Malformed questions." };
    live.batcher.flush();
    const answered = new Promise<Decision>((resolve) => live.questions.set(qid, { input, resolve }));
    await this.o.bus.publish(id, { type: "question", id: qid, questions: parsed.data });
    await this.setStatus(id, "waiting");
    return answered;
  }

  private denyQuestions(live: Live, message: string) {
    for (const q of live.questions.values()) q.resolve({ allow: false, message });
    live.questions.clear();
  }

  private async setStatus(id: string, state: SessionStatus, error?: string) {
    await this.o.sessions.update(id, { status: state });
    await this.o.bus.publish(id, error ? { type: "status", state, error } : { type: "status", state });
  }

  private withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(id, next);
    void next.finally(() => {
      if (this.locks.get(id) === next) this.locks.delete(id);
    }).catch(() => {});
    return next;
  }
}
