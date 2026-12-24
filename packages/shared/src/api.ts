import { z } from "zod";
import { Envelope, SessionStatus } from "./events";

export const HealthRes = z.object({ ok: z.literal(true), version: z.string() });
export type HealthRes = z.infer<typeof HealthRes>;

export const SessionSummary = z.object({
  id: z.string(),
  title: z.string().nullable(),
  status: SessionStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Set when a schedule started this session (it ran unattended). */
  scheduleId: z.string().optional(),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

export const SessionDetail = SessionSummary.extend({
  lastSeq: z.number().int().nonnegative(),
  /** Question ids waiting for an answer. */
  pendingQuestions: z.array(z.string()),
  /** Approval ids waiting for a decision. */
  pendingApprovals: z.array(z.string()),
});
export type SessionDetail = z.infer<typeof SessionDetail>;

export const ListSessionsRes = z.object({ items: z.array(SessionSummary) });
export type ListSessionsRes = z.infer<typeof ListSessionsRes>;

export const CreateSessionReq = z.object({ title: z.string().min(1).max(200).optional() }).default({});
export const RenameSessionReq = z.object({ title: z.string().min(1).max(200) });

export const SendMessageReq = z.object({
  text: z.string().trim().min(1).max(100_000),
  /** File ids from uploads (Stage 08). */
  attachments: z.array(z.string()).max(20).default([]),
  /** The browser's time zone (IANA), so "tomorrow at 9" means the person's 9am. Checked by the server. */
  tz: z.string().max(64).optional(),
});
export type SendMessageReq = z.infer<typeof SendMessageReq>;

export const AnswerReq = z.object({
  /** Answer per question text; free text is allowed ("Other"). */
  answers: z.record(z.string(), z.string().max(5000)),
});
export type AnswerReq = z.infer<typeof AnswerReq>;

export const ApprovalReq = z.object({ allow: z.boolean() });

export const ListEventsQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(5000).default(1000),
});
export const ListEventsRes = z.object({ items: z.array(Envelope) });
export type ListEventsRes = z.infer<typeof ListEventsRes>;

export const FileInfo = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  kind: z.enum(["upload", "output"]),
  note: z.string().optional(),
  createdAt: z.string(),
  /** Whether the server can show an in-browser preview (Office files are converted to PDF). */
  preview: z.enum(["inline", "pdf", "none"]),
});
export type FileInfo = z.infer<typeof FileInfo>;
export const UploadRes = z.object({ items: z.array(FileInfo) });
export type UploadRes = z.infer<typeof UploadRes>;
export const ListFilesRes = z.object({ items: z.array(FileInfo) });
export type ListFilesRes = z.infer<typeof ListFilesRes>;

export const ErrorRes = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
export type ErrorRes = z.infer<typeof ErrorRes>;

/** One of the apps a person can connect (Stage 12). */
export const ConnectionInfo = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** What connecting allows, in plain words. */
  scopes: z.array(z.string()),
  status: z.enum(["connected", "needs_reauth", "not_connected"]),
  /** Who it's connected as, when the app says (e.g. an email address). */
  account: z.string().optional(),
  connectedAt: z.string().optional(),
});
export type ConnectionInfo = z.infer<typeof ConnectionInfo>;
export const ListConnectionsRes = z.object({ items: z.array(ConnectionInfo) });
export type ListConnectionsRes = z.infer<typeof ListConnectionsRes>;

/** The sandbox browser's latest screen (Stage 13). Sent on the stream as { frame }, never stored. */
export const BrowserFrame = z.object({ url: z.string(), title: z.string(), jpeg: z.string(), at: z.string() });
export type BrowserFrame = z.infer<typeof BrowserFrame>;

// ---- Scheduled tasks (Stage 15) -----------------------------------------------

/** An IANA time zone this runtime knows, e.g. America/New_York. */
export const TimeZone = z.string().min(1).max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, "Unknown time zone");

export const ScheduleNotify = z.object({ email: z.boolean(), push: z.boolean() });
export type ScheduleNotify = z.infer<typeof ScheduleNotify>;

/** Repeating (a 5-field cron, in tz) or once (an ISO time). */
export const ScheduleWhen = z.union([
  z.object({ cron: z.string().trim().min(9).max(100) }).strict(),
  z.object({ runAt: z.iso.datetime({ offset: true }) }).strict(),
]);
export type ScheduleWhen = z.infer<typeof ScheduleWhen>;

export const ScheduleInput = z.object({
  name: z.string().trim().min(1).max(80),
  /** What each run is told. Runs start fresh, so it must make sense on its own. */
  prompt: z.string().trim().min(1).max(4000),
  when: ScheduleWhen,
  tz: TimeZone,
  notify: ScheduleNotify.default({ email: false, push: true }),
  enabled: z.boolean().default(true),
});
export type ScheduleInput = z.infer<typeof ScheduleInput>;

export const SchedulePatch = ScheduleInput.partial();
export type SchedulePatch = z.infer<typeof SchedulePatch>;

export const ScheduleRun = z.object({
  at: z.string(),
  outcome: z.enum(["started", "skipped", "failed"]),
  sessionId: z.string().optional(),
  reason: z.string().optional(),
  /** The session's status now, for started runs. */
  status: SessionStatus.optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;

export const Schedule = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
  when: ScheduleWhen,
  tz: z.string(),
  notify: ScheduleNotify,
  enabled: z.boolean(),
  /** When it fires next (ISO), or null: disabled, or a one-off that has run. */
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  /** The latest runs, newest first. */
  runs: z.array(ScheduleRun),
  createdBySessionId: z.string().nullable(),
  createdAt: z.string(),
});
export type Schedule = z.infer<typeof Schedule>;

/** A browser's push subscription (the standard PushSubscription JSON). */
export const PushSubscriptionInput = z.object({
  endpoint: z.url().max(2000).refine((u) => u.startsWith("https://"), "Push endpoints are https"),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>;
