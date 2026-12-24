import { randomBytes } from "node:crypto";
import { Policy } from "@sf/agent";
import { Question, type AgentEvent, type SendMessageReq, type SessionDetail, type SessionStatus } from "@sf/shared";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FileInfo } from "@sf/shared";
import type { AuditLog } from "../audit/log";
import { FileStore, MAX_SESSION_BYTES } from "../files/store";
import { sanitizeName, uniqueName } from "../files/types";
import type { EventBus } from "../events/bus";
import { TextBatcher } from "../events/textBatcher";
import type { Sandbox, SandboxManager } from "../sandbox";
import { ConflictError, NotFoundError } from "./errors";
import type { SessionRecord, SessionStore } from "./store";
import { provisionalTitle, type Titler } from "./title";
import { ReauthNeededError, type Connections } from "../connectors/connections";
import type { McpGateway } from "../connectors/gateway";
import { TimeZone, type BrowserFrame, type RunConfig, type TakeoverInput } from "@sf/shared";
import { EventEmitter } from "node:events";

export type Decision = { allow: true; updatedInput?: Record<string, unknown> } | { allow: false; message: string };
type DecidedBy = "user" | "timeout" | "stopped";

export interface SessionServiceOptions {
  sessions: SessionStore;
  bus: EventBus;
  sandboxes: SandboxManager;
  /** Decides every tool call except questions. Defaults to the standard policy. */
  policy?: Policy;
  audit?: AuditLog;
  /** Uploaded and delivered files. Without one, uploads and send_file are refused. */
  files?: FileStore;
  /** How long an approval waits before it counts as declined. Default 30 minutes. */
  approvalTimeoutMs?: number;
  /** The same for runs a schedule started, where nobody is watching. Default 24 hours. */
  unattendedApprovalTimeoutMs?: number;
  model?: string;
  /**
   * Tools the host runs for the agent (web search and fetch), so the sandbox needs no internet.
   * Without them the agent has no web tools.
   */
  hostTools?: HostTools;
  /** Offer the browser tool (Stage 13): its egress proxy is running. */
  browser?: boolean;
  /** Subagents (Stage 14), passed to every run. Unset: the runner turns them on, with the main model and the default budget. */
  subagents?: RunConfig["subagents"];
  /** The person's connected apps (Stage 12). Without them the agent has no app tools. */
  connectors?: { connections: Connections; gateway: McpGateway };
  /** Names a task from its first message. Without one, the message itself (shortened) is the title. */
  titler?: Titler;
  textBatchMs?: number;
  log?: (m: string) => void;
}

/** Creates schedules the agent asked for (Stage 15), once the person allowed it. */
export interface Scheduling {
  createFromAgent(userId: string, sessionId: string, input: Record<string, unknown>): Promise<{ ok: boolean; content: string }>;
}

/** Host-run tools: which are on offer, and a handler with fresh limits for each run. */
export interface HostTools {
  available(): readonly string[];
  forRun(): (name: string, input: unknown) => Promise<{ ok: boolean; content: string }>;
}

/** Something the run is paused on until the person responds. */
interface Pending {
  kind: "question" | "approval";
  input: Record<string, unknown>;
  resolve: (d: Decision, by: DecidedBy) => void;
}

/** What the service keeps per session while its sandbox is up. */
interface Live {
  sandbox: Sandbox;
  /** A start message has been sent to this sandbox (later turns are follow-ups). */
  started: boolean;
  running: boolean;
  batcher: TextBatcher;
  pending: Map<string, Pending>;
  /** Set while the agent has handed the browser to the person. */
  handoff?: { reason: string };
  /** Whose session this is (app tools run with this person's connections). */
  userId?: string;
  /** App calls the policy or the person allowed and that haven't run yet (tool + exact input). */
  allowed?: string[];
  /** App tools offered in the current run: agent tool name → marked read-only by the app. */
  readOnly?: Map<string, boolean>;
  /** A schedule started this session: nobody is watching, so no questions and long approval waits. */
  unattended?: boolean;
  /** The person's time zone, from their browser (or the schedule). */
  timezone?: string;
  /** Runs host tools for the current run (its own limits); replaced when a new run starts. */
  hostCall?: (name: string, input: unknown) => Promise<{ ok: boolean; content: string }>;
}

/** A call's identity for matching an approval: tool name and input with keys in a fixed order. */
function callKey(tool: string, input: unknown): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)])) : v;
  return `${tool} ${JSON.stringify(stable(input))}`;
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url").replace(/[^A-Za-z0-9]/g, "x")}`;

/**
 * Sessions: their metadata, their event stream, and the conversation with their sandbox.
 * Every tool call passes the permission policy here; questions and approvals pause the run
 * until the person responds. Every change the UI should see goes through the bus as an event.
 */
export class SessionService {
  private live = new Map<string, Live>();
  private locks = new Map<string, Promise<unknown>>();
  /** The browser's latest screen per session: kept in memory only (screens aren't stored). */
  private readonly frames = new Map<string, BrowserFrame>();
  private readonly frameEvents = new EventEmitter().setMaxListeners(0);
  /** Set on shutdown: runners closing after this aren't failures, and recovery deals with them on the next start. */
  private closing = false;
  private readonly log: (m: string) => void;
  private readonly policy: Policy;
  private scheduling?: Scheduling;

  constructor(private readonly o: SessionServiceOptions) {
    this.log = o.log ?? (() => {});
    this.policy = o.policy ?? new Policy();
    // A run waiting for the person (up to a day, for scheduled runs) keeps its sandbox.
    o.sandboxes.keepWhile?.((id) => (this.live.get(id)?.pending.size ?? 0) > 0);
  }

  /** Lets the agent create schedules (set once the schedule service exists: they need each other). */
  setScheduling(s: Scheduling) {
    this.scheduling = s;
  }

  // ---- metadata -------------------------------------------------------------

  /** A session a schedule starts: it runs unattended. */
  async createScheduled(userId: string, o: { title: string; scheduleId: string }): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const s: SessionRecord = { id: newId("s"), userId, title: o.title, status: "idle", createdAt: now, updatedAt: now, sdkSessionId: null, scheduleId: o.scheduleId };
    await this.o.sessions.insert(s);
    return s;
  }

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
    const pending = [...(this.live.get(id)?.pending.entries() ?? [])];
    return {
      id: s.id, title: s.title, status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt, ...(s.scheduleId ? { scheduleId: s.scheduleId } : {}),
      lastSeq: await this.o.bus.lastSeq(id),
      pendingQuestions: pending.filter(([, p]) => p.kind === "question").map(([k]) => k),
      pendingApprovals: pending.filter(([, p]) => p.kind === "approval").map(([k]) => k),
    };
  }

  async rename(userId: string, id: string, title: string) {
    await this.require(userId, id);
    const s = await this.o.sessions.update(id, { title });
    await this.o.bus.publish(id, { type: "session_updated", title });
    return s!;
  }

  async delete(userId: string, id: string) {
    this.frames.delete(id);
    await this.require(userId, id);
    const live = this.live.get(id);
    if (live) this.cancelPending(null, live, "The session was deleted.");
    this.live.delete(id);
    await this.o.sandboxes.destroy(id);
    await this.o.bus.forget(id);
    await this.o.files?.deleteSession(id);
    await this.o.sessions.delete(id);
  }

  // ---- files ----------------------------------------------------------------

  /**
   * Adds uploaded files to a session: stores them, copies them into the sandbox's uploads/
   * folder (starting the sandbox if needed), and announces each with a file event.
   * Names are made safe and unique; the temporary files are consumed.
   */
  async addUploads(userId: string, id: string, uploads: { tmpPath: string; name: string; size: number }[]): Promise<FileInfo[]> {
    await this.require(userId, id);
    const store = this.requireFiles();
    const incoming = uploads.reduce((s, u) => s + u.size, 0);
    if (store.bytesUsed(id) + incoming > MAX_SESSION_BYTES) {
      await Promise.all(uploads.map((u) => unlink(u.tmpPath).catch(() => {})));
      throw new ConflictError("This task has reached its 1 GB file limit.");
    }
    const taken = store.uploadNames(id);
    const staging = await mkdtemp(path.join(os.tmpdir(), "sf-upload-"));
    const out: FileInfo[] = [];
    try {
      const recs = [];
      for (const u of uploads) {
        const name = uniqueName(sanitizeName(u.name), taken);
        taken.add(name);
        recs.push(await store.add({ sessionId: id, tmpPath: u.tmpPath, name, kind: "upload" }));
      }
      // Copy into the sandbox under their final names.
      const { copyFile } = await import("node:fs/promises");
      for (const r of recs) await copyFile(r.storagePath, path.join(staging, r.name));
      const live = await this.ensureLive(id);
      await live.sandbox.putFiles(staging, "uploads");
      for (const r of recs) {
        await this.o.bus.publish(id, { type: "file", id: r.id, name: r.name, mime: r.mime, size: r.size, kind: "upload" });
        out.push(FileStore.toInfo(r));
      }
      return out;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  listFiles(userId: string, id: string) {
    return this.require(userId, id).then(() => this.requireFiles().list(id).map(FileStore.toInfo));
  }

  async file(userId: string, id: string, fileId: string) {
    await this.require(userId, id);
    const rec = this.requireFiles().get(id, fileId);
    if (!rec) throw new NotFoundError("file");
    return rec;
  }

  private requireFiles(): FileStore {
    if (!this.o.files) throw new ConflictError("File storage is not configured.");
    return this.o.files;
  }

  /** Copies a file the agent delivered out of the sandbox, stores it and announces it. */
  private async deliver(id: string, live: Live, rel: string, note?: string) {
    const store = this.o.files;
    if (!store) return;
    const tmp = await store.tmpPath(id);
    try {
      await live.sandbox.getFile(rel, tmp);
      const name = sanitizeName(path.posix.basename(rel));
      const r = await store.add({ sessionId: id, tmpPath: tmp, name, kind: "output", note });
      live.batcher.flush();
      await this.o.bus.publish(id, { type: "file", id: r.id, name: r.name, mime: r.mime, size: r.size, kind: "output", ...(note ? { note } : {}) });
    } catch (err) {
      await unlink(tmp).catch(() => {});
      this.log(`[${id}] could not deliver ${rel}: ${err instanceof Error ? err.message : err}`);
    }
  }

  // ---- conversation ---------------------------------------------------------

  /** Adds a user message. Starts the agent, or queues the message as a follow-up if it's working. */
  send(userId: string, id: string, req: SendMessageReq): Promise<void> {
    return this.withLock(id, async () => {
      const s = await this.require(userId, id);
      const attached = req.attachments.map((fid) => {
        const r = this.o.files?.get(id, fid);
        if (!r || r.kind !== "upload") throw new NotFoundError(`file ${fid}`);
        return r;
      });
      await this.o.bus.publish(id, { type: "user_message", id: newId("m"), text: req.text, attachments: req.attachments });
      if (!s.title) await this.nameFromFirstMessage(id, req.text);
      const live = await this.ensureLive(id);
      this.o.sandboxes.touch(id);
      live.unattended = !!s.scheduleId;
      if (req.tz && TimeZone.safeParse(req.tz).success) live.timezone = req.tz;
      // Tell the agent which files came with this message.
      const prompt = attached.length
        ? `${req.text}\n\n[Attached: ${attached.map((r) => `uploads/${r.name} (${describeType(r.mime)}, ${formatBytes(r.size)})`).join("; ")}]`
        : req.text;

      if (live.running) {
        live.sandbox.conn.send({ t: "message", text: prompt });
        return;
      }
      live.running = true;
      live.userId = userId;
      live.hostCall = this.o.hostTools?.forRun();
      await this.setStatus(id, "running");
      // Each new run gets the current list of apps and tools (the person may have connected one since).
      const config = await this.runConfig(userId, live);
      if (!live.started) {
        live.started = true;
        live.sandbox.conn.send({ t: "start", prompt, resume: s.sdkSessionId ?? undefined, config });
      } else {
        live.sandbox.conn.send({ t: "message", text: prompt, config });
      }
    });
  }

  async stop(userId: string, id: string) {
    await this.require(userId, id);
    const live = this.live.get(id);
    if (!live?.running) return;
    this.cancelPending(id, live, "The run was stopped.");
    await this.endHandoff(id, live, "stopped");
    live.sandbox.conn.send({ t: "stop" });
  }

  // ---- the browser (Stage 13) ------------------------------------------------

  /** The browser's latest screen, if there's been one. */
  async browserFrame(userId: string, id: string): Promise<BrowserFrame | undefined> {
    await this.require(userId, id);
    return this.frames.get(id);
  }

  /** Calls `cb` with each new screen. Returns the unsubscribe function. */
  onBrowserFrame(id: string, cb: (f: BrowserFrame) => void): () => void {
    this.frameEvents.on(id, cb);
    return () => this.frameEvents.off(id, cb);
  }

  /** The person's click or keystroke in the live view; only while the agent has handed over control. */
  async browserInput(userId: string, id: string, input: TakeoverInput) {
    await this.require(userId, id);
    const live = this.live.get(id);
    if (!live?.handoff) throw new ConflictError("The browser isn't handed over to you right now.");
    live.sandbox.conn.send({ t: "browser_input", input });
  }

  /** The person is done: give the browser back to the agent. */
  async browserDone(userId: string, id: string) {
    await this.require(userId, id);
    const live = this.live.get(id);
    if (!live?.handoff) throw new ConflictError("The browser isn't handed over to you right now.");
    await this.endHandoff(id, live, "user");
  }

  private async endHandoff(id: string, live: Live, by: "user" | "stopped") {
    if (!live.handoff) return;
    live.handoff = undefined;
    live.sandbox.conn.send({ t: "browser_handoff_done" });
    await this.o.bus.publish(id, { type: "browser_handoff_ended", by });
    if (by === "user" && live.running && live.pending.size === 0) await this.setStatus(id, "running");
  }

  /** Answers a question the agent asked with AskUserQuestion. */
  async answer(userId: string, id: string, questionId: string, answers: Record<string, string>) {
    await this.require(userId, id);
    const { live, p } = this.takePending(id, questionId, "question");
    await this.o.bus.publish(id, { type: "question_answered", id: questionId, answers });
    await this.afterResolved(id, live);
    p.resolve({ allow: true, updatedInput: { ...p.input, answers } }, "user");
  }

  /** Allows or declines one action the agent asked to take. */
  async approve(userId: string, id: string, approvalId: string, allow: boolean) {
    await this.require(userId, id);
    const { p } = this.takePending(id, approvalId, "approval");
    p.resolve(allow ? { allow: true } : { allow: false, message: "Declined by the person. Don't retry it; ask them what they'd like instead." }, "user");
  }

  async shutdown() {
    this.closing = true;
    for (const [id, live] of this.live) {
      // Not announced: these sessions stay "running"/"waiting" in the store, and recover()
      // marks them interrupted (closing their questions and approvals) on the next start.
      this.cancelPending(null, live, "The server is shutting down.");
      live.batcher.flush();
      this.live.delete(id);
    }
  }

  /**
   * After a restart: sessions that were running or waiting lost their runner with the old
   * process. Each is marked interrupted, and whatever it was waiting on is closed, so the UI
   * shows the true state. Sending a message (or Resume) continues the same agent conversation.
   * Call before serving requests. Returns the ids recovered.
   */
  async recover(): Promise<string[]> {
    const stuck = await this.o.sessions.listByStatus(["running", "waiting"]);
    for (const s of stuck) {
      const { questions, approvals, handoff } = await this.openRequests(s.id);
      const reason = "The server restarted.";
      if (handoff) await this.o.bus.publish(s.id, { type: "browser_handoff_ended", by: "stopped" });
      for (const q of questions) await this.o.bus.publish(s.id, { type: "question_closed", id: q, reason });
      for (const a of approvals) await this.o.bus.publish(s.id, { type: "approval_decided", id: a, allow: false, by: "stopped" });
      await this.setStatus(s.id, "interrupted");
      this.log(`[${s.id}] interrupted by a restart`);
    }
    return stuck.map((s) => s.id);
  }

  /** Questions and approvals in the event log that were never answered or decided. */
  private async openRequests(id: string) {
    const questions = new Set<string>();
    const approvals = new Set<string>();
    let handoff = false;
    for (let after = 0; ; ) {
      const page = await this.o.bus.replay(id, after, 5_000);
      if (page.length === 0) break;
      for (const { event: e } of page) {
        if (e.type === "question") questions.add(e.id);
        else if (e.type === "question_answered" || e.type === "question_closed") questions.delete(e.id);
        else if (e.type === "approval_request") approvals.add(e.id);
        else if (e.type === "approval_decided") approvals.delete(e.id);
        else if (e.type === "browser_handoff") handoff = true;
        else if (e.type === "browser_handoff_ended") handoff = false;
      }
      after = page.at(-1)!.seq;
    }
    return { questions: [...questions], approvals: [...approvals], handoff };
  }

  /** Gives an untitled task a title: its first message at once, then a better one from the model. */
  private async nameFromFirstMessage(id: string, text: string) {
    const first = provisionalTitle(text);
    if (!first) return;
    await this.o.sessions.update(id, { title: first });
    await this.o.bus.publish(id, { type: "session_updated", title: first });
    const titler = this.o.titler;
    if (!titler) return;
    void (async () => {
      try {
        const better = await titler(text);
        // Only if nobody renamed it meanwhile.
        if (!better || (await this.o.sessions.get(id))?.title !== first) return;
        await this.o.sessions.update(id, { title: better });
        await this.o.bus.publish(id, { type: "session_updated", title: better });
      } catch (err) {
        this.log(`[${id}] title failed: ${err instanceof Error ? err.message : err}`);
      }
    })();
  }

  // ---- internals ------------------------------------------------------------

  private async runConnectorTool(id: string, live: Live, name: string, input: Record<string, unknown>): Promise<{ ok: boolean; content: string }> {
    const c = this.o.connectors;
    if (!c || !live.userId) return { ok: false, content: "Apps aren't available here." };
    if (name === "suggest_connector") return this.suggestConnector(id, String(input.connector ?? ""), String(input.reason ?? "").slice(0, 200));
    const server = String(input.server ?? "");
    const tool = String(input.tool ?? "");
    const agentTool = `mcp__${server}__${tool}`;
    const args = (input.args ?? {}) as Record<string, unknown>;
    if (!live.readOnly?.has(agentTool)) return { ok: false, content: `${agentTool} isn't available in this run.` };
    // The sandbox is untrusted: run only a call the permission check allowed, with exactly that input, once.
    const i = live.allowed?.indexOf(callKey(agentTool, args)) ?? -1;
    if (i < 0) {
      this.log(`[${id}] refused an app call that wasn't approved: ${agentTool}`);
      return { ok: false, content: `${agentTool} wasn't approved with this input.` };
    }
    live.allowed!.splice(i, 1);
    try {
      return await c.gateway.call(live.userId, server, tool, args);
    } catch (err) {
      if (err instanceof ReauthNeededError) {
        await this.suggestConnector(id, server, "it stopped accepting the saved sign-in", true);
        return { ok: false, content: `${c.connections.def(server)?.name ?? server} needs reconnecting. The person has been asked to reconnect it; stop and tell them.` };
      }
      return { ok: false, content: `${server} failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** What a new run may use: host tools, the person's connected apps (with their tools), apps it may suggest. */
  private async runConfig(userId: string, live: Live): Promise<RunConfig> {
    const config: RunConfig = {
      model: this.o.model,
      ...(this.o.hostTools ? { hostTools: [...this.o.hostTools.available()] } : {}),
      ...(this.o.browser ? { browser: true } : {}),
      ...(this.o.subagents ? { subagents: this.o.subagents } : {}),
      ...(live.unattended ? { unattended: true } : this.scheduling ? { scheduling: true } : {}),
      ...(live.timezone ? { timezone: live.timezone } : {}),
    };
    live.readOnly = new Map();
    const c = this.o.connectors;
    if (!c) return config;
    const { tools, reauth } = await c.gateway.toolsFor(userId);
    for (const app of tools) for (const t of app.tools) live.readOnly.set(`mcp__${app.server}__${t.name}`, t.annotations?.readOnlyHint === true);
    const connected = new Set(tools.map((t) => t.server));
    config.connectors = tools.map((t) => ({ server: t.server, name: t.name, tools: t.tools }));
    config.suggestable = c.connections
      .list(userId)
      .filter((x) => !connected.has(x.id))
      .map((x) => ({ id: x.id, name: x.name, description: x.description, ...(x.status !== "not_connected" || reauth.includes(x.id) ? { reconnect: true } : {}) }));
    return config;
  }

  /** Asks the person to connect (or reconnect) an app: a card in the chat. */
  private async suggestConnector(id: string, connector: string, reason: string, reconnect?: boolean): Promise<{ ok: boolean; content: string }> {
    const def = this.o.connectors?.connections.def(connector);
    if (!def) return { ok: false, content: `There's no app called ${connector}.` };
    const status = this.o.connectors!.connections.list(this.live.get(id)?.userId ?? "").find((x) => x.id === connector)?.status;
    const again = reconnect ?? status === "needs_reauth";
    await this.o.bus.publish(id, { type: "connector_suggestion", connector, name: def.name, reason, reconnect: again });
    return {
      ok: true,
      content: `The person now sees a card asking them to ${again ? "reconnect" : "connect"} ${def.name}. Stop here and tell them in one line; they'll say when it's done.`,
    };
  }

  /** Runs a tool the sandbox can't (it has no internet, and holds no tokens) and sends the result back to the runner. */
  private async runHostTool(id: string, live: Live, reqId: string, name: string, input: Record<string, unknown>) {
    let r: { ok: boolean; content: string };
    if (name === "mcp" || name === "suggest_connector") {
      r = await this.runConnectorTool(id, live, name, input);
    } else if (name === "schedule_create") {
      r = await this.createSchedule(id, live, input);
    } else if (!this.o.hostTools?.available().includes(name) || !live.hostCall) r = { ok: false, content: `${name} isn't available.` };
    else {
      try {
        r = await live.hostCall(name, input);
      } catch (err) {
        r = { ok: false, content: `${name} failed: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (this.live.get(id) === live) live.sandbox.conn.send({ t: "host_tool_result", reqId, ok: r.ok, content: r.content });
  }

  /** schedule_create, only as the person allowed it (the same exact input, once), and never from a scheduled run. */
  private async createSchedule(id: string, live: Live, input: Record<string, unknown>): Promise<{ ok: boolean; content: string }> {
    if (!this.scheduling || live.unattended || !live.userId) return { ok: false, content: "Scheduling isn't available here." };
    const i = live.allowed?.indexOf(callKey("mcp__sf__schedule_create", input)) ?? -1;
    if (i < 0) return { ok: false, content: "The person hasn't allowed this schedule." };
    live.allowed!.splice(i, 1);
    return this.scheduling.createFromAgent(live.userId, id, input);
  }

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
      pending: new Map(),
    };
    this.live.set(id, live);
    void this.readRunner(id, live);
    return live;
  }

  /** Reads everything the runner says until its connection closes. */
  private async readRunner(id: string, live: Live) {
    try {
      for await (const m of live.sandbox.conn.messages()) {
        if (this.closing) break; // whatever a runner says while the server shuts down is left for recover()
        this.o.sandboxes.touch(id);
        switch (m.t) {
          case "event":
            // The service owns the session status; the agent's own status events are not forwarded.
            if (m.event.type !== "status") live.batcher.push(m.event as AgentEvent);
            break;
          case "sdk_session":
            await this.o.sessions.update(id, { sdkSessionId: m.sdkSessionId });
            break;
          case "browser_frame": {
            const f = { url: m.url, title: m.title, jpeg: m.jpeg, at: new Date().toISOString() };
            this.frames.set(id, f);
            this.frameEvents.emit(id, f);
            break;
          }
          case "browser_handoff":
            live.handoff = { reason: m.reason.slice(0, 300) };
            await this.o.bus.publish(id, { type: "browser_handoff", reason: live.handoff.reason });
            await this.setStatus(id, "waiting");
            break;
          case "permission_request":
            void this.decide(id, live, m.reqId, m.tool, m.input, m.agent?.slice(0, 120));
            break;
          case "file_ready":
            await this.deliver(id, live, m.path, m.note);
            break;
          case "host_tool":
            void this.runHostTool(id, live, m.reqId, m.name, m.input);
            break;
          case "exit":
            live.batcher.flush();
            live.running = false;
            this.cancelPending(id, live, "The run ended.");
            if (live.handoff) {
              live.handoff = undefined;
              await this.o.bus.publish(id, { type: "browser_handoff_ended", by: "stopped" });
            }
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
    if (this.closing) return;
    this.cancelPending(id, live, "The sandbox stopped.");
    if (live.handoff) {
      live.handoff = undefined;
      await this.o.bus.publish(id, { type: "browser_handoff_ended", by: "stopped" });
    }
    if (this.live.get(id) === live) this.live.delete(id);
    if (live.running) {
      live.running = false;
      if (await this.o.sessions.get(id)) await this.setStatus(id, "error", "The sandbox stopped unexpectedly.");
    }
  }

  private async decide(id: string, live: Live, reqId: string, tool: string, input: Record<string, unknown>, agent?: string) {
    let d: Decision;
    try {
      d =
        tool === "AskUserQuestion"
          ? live.unattended
            ? { allow: false, message: "Nobody is watching this scheduled run, so there's no one to ask. Take the most reasonable reading, say which in your summary, and continue." }
            : await this.askUser(id, live, reqId, input)
          : await this.applyPolicy(id, live, reqId, tool, input, agent);
    } catch (err) {
      d = { allow: false, message: `Permission check failed: ${err instanceof Error ? err.message : err}` };
    }
    // App calls are checked again when they reach the host: remember exactly what was allowed.
    if (d.allow && (/^mcp__(?!sf__)/.test(tool) || tool === "mcp__sf__schedule_create")) (live.allowed ??= []).push(callKey(tool, d.updatedInput ?? input));
    if (live.sandbox.conn.isClosed) return;
    try {
      live.sandbox.conn.send(
        d.allow ? { t: "permission_result", reqId, allow: true, updatedInput: d.updatedInput } : { t: "permission_result", reqId, allow: false, message: d.message },
      );
    } catch (err) {
      this.log(`[${id}] could not send permission result: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async applyPolicy(id: string, live: Live, reqId: string, tool: string, input: Record<string, unknown>, agent?: string): Promise<Decision> {
    const r = this.policy.evaluate({ tool, input, workspace: live.sandbox.workspacePath, readOnly: live.readOnly?.get(tool) });
    const audit = (decision: "allow" | "deny", decidedBy: "policy" | DecidedBy, approvalId?: string) =>
      this.o.audit?.record({ sessionId: id, tool, input, tier: r.tier, rule: r.rule, decision, decidedBy, approvalId, ...(agent ? { agent } : {}) });

    if (r.tier === "auto") {
      await audit("allow", "policy");
      return { allow: true };
    }
    if (r.tier === "never") {
      await audit("deny", "policy");
      return { allow: false, message: r.message };
    }

    // ask: show an approval card and wait for the person (or the timeout).
    const approvalId = `a_${reqId.replace(/[^A-Za-z0-9]/g, "").slice(0, 16)}`;
    live.batcher.flush();
    let timer: NodeJS.Timeout | undefined;
    const decided = new Promise<{ d: Decision; by: DecidedBy }>((resolve) => {
      live.pending.set(approvalId, { kind: "approval", input, resolve: (d, by) => resolve({ d, by }) });
      timer = setTimeout(() => {
        if (live.pending.delete(approvalId)) {
          resolve({ d: { allow: false, message: "Declined: no one approved this in time. Don't retry it; tell the person what you wanted to do." }, by: "timeout" });
        }
      }, live.unattended ? (this.o.unattendedApprovalTimeoutMs ?? 24 * 3600_000) : (this.o.approvalTimeoutMs ?? 30 * 60_000));
      timer.unref?.();
    });
    await this.o.bus.publish(id, { type: "approval_request", id: approvalId, action: r.action, target: r.target, detail: r.detail, ...(agent ? { by: agent } : {}) });
    await this.setStatus(id, "waiting");

    const { d, by } = await decided;
    clearTimeout(timer);
    await this.o.bus.publish(id, { type: "approval_decided", id: approvalId, allow: d.allow, by });
    await this.afterResolved(id, live);
    await audit(d.allow ? "allow" : "deny", by, approvalId);
    return d;
  }

  private async askUser(id: string, live: Live, qid: string, input: Record<string, unknown>): Promise<Decision> {
    const parsed = Question.array().safeParse(input.questions);
    if (!parsed.success || parsed.data.length === 0) return { allow: false, message: "Malformed questions." };
    live.batcher.flush();
    const answered = new Promise<Decision>((resolve) => live.pending.set(qid, { kind: "question", input, resolve: (d) => resolve(d) }));
    await this.o.bus.publish(id, { type: "question", id: qid, questions: parsed.data });
    await this.setStatus(id, "waiting");
    return answered;
  }

  private takePending(id: string, key: string, kind: Pending["kind"]) {
    const live = this.live.get(id);
    const p = live?.pending.get(key);
    if (!live || !p || p.kind !== kind) throw new NotFoundError(kind);
    live.pending.delete(key);
    return { live, p };
  }

  /** Back to "running" once nothing is waiting on the person. */
  private async afterResolved(id: string, live: Live) {
    if (live.pending.size === 0 && live.running) await this.setStatus(id, "running");
  }

  /** Resolves everything the run was waiting on as declined. With a session id, open questions are closed for the UI too. */
  private cancelPending(id: string | null, live: Live, message: string) {
    for (const [key, p] of live.pending) {
      p.resolve({ allow: false, message: `Cancelled: ${message}` }, "stopped");
      if (id && p.kind === "question") void this.o.bus.publish(id, { type: "question_closed", id: key, reason: message });
    }
    live.pending.clear();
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

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function describeType(mime: string) {
  const known: Record<string, string> = {
    "text/csv": "CSV", "text/markdown": "Markdown", "text/plain": "text", "application/pdf": "PDF", "application/json": "JSON",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  };
  return known[mime] ?? (mime.startsWith("image/") ? "image" : mime);
}
