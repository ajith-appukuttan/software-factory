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
