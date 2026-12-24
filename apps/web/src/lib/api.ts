import {
  HealthRes, ListConnectionsRes, ListEventsRes, ListFilesRes, ListSessionsRes, Schedule, ScheduleNotify, SessionDetail, SessionSummary, UploadRes,
  type AnswerReq, type FileInfo, type ScheduleInput, type SchedulePatch, type SendMessageReq, type TakeoverInput,
} from "@sf/shared";
import { z as zod } from "zod";
import type { z } from "zod";

const BASE = import.meta.env.VITE_API_URL ?? "/api";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function call<T extends z.ZodType>(schema: T | null, method: string, path: string, body?: unknown): Promise<z.infer<T>> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiError(res.status, err?.error?.code ?? "http_error", err?.error?.message ?? `Request failed (${res.status})`);
  }
  if (!schema || res.status === 204) return undefined as z.infer<T>;
  return schema.parse(await res.json());
}

async function callVoid(method: string, path: string, body?: unknown): Promise<void> {
  await call(null, method, path, body);
}

/** This browser's time zone, e.g. America/New_York. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const ScheduleList = zod.object({ items: zod.array(Schedule), channels: ScheduleNotify });

export const api = {
  health: () => call(HealthRes, "GET", "/health"),
  listSessions: () => call(ListSessionsRes, "GET", "/sessions"),
  createSession: (title?: string) => call(SessionSummary, "POST", "/sessions", title ? { title } : {}),
  getSession: (id: string) => call(SessionDetail, "GET", `/sessions/${id}`),
  renameSession: (id: string, title: string) => call(SessionSummary, "PATCH", `/sessions/${id}`, { title }),
  deleteSession: (id: string) => callVoid("DELETE", `/sessions/${id}`),
  events: (id: string, after = 0) => call(ListEventsRes, "GET", `/sessions/${id}/events?after=${after}`),
  // The time zone goes with every message, so "tomorrow at 9" means the person's 9am.
  send: (id: string, body: SendMessageReq) => callVoid("POST", `/sessions/${id}/messages`, { tz: browserTimeZone(), ...body }),
  stop: (id: string) => callVoid("POST", `/sessions/${id}/stop`),
  approve: (id: string, approvalId: string, allow: boolean) => callVoid("POST", `/sessions/${id}/approvals/${approvalId}`, { allow }),
  answer: (id: string, questionId: string, body: AnswerReq) => callVoid("POST", `/sessions/${id}/answers/${questionId}`, body),
  listConnections: () => call(ListConnectionsRes, "GET", "/connections"),
  browserInput: (id: string, input: TakeoverInput) => callVoid("POST", `/sessions/${id}/browser/input`, input),
  browserDone: (id: string) => callVoid("POST", `/sessions/${id}/browser/done`),
  disconnect: (id: string) => callVoid("DELETE", `/connections/${id}`),
  listSchedules: () => call(ScheduleList, "GET", "/schedules"),
  createSchedule: (body: ScheduleInput) => call(Schedule, "POST", "/schedules", body),
  updateSchedule: (id: string, body: SchedulePatch) => call(Schedule, "PATCH", `/schedules/${id}`, body),
  deleteSchedule: (id: string) => callVoid("DELETE", `/schedules/${id}`),
  runSchedule: (id: string) => call(zod.object({ sessionId: zod.string() }), "POST", `/schedules/${id}/run`),
  pushKey: () => call(zod.object({ publicKey: zod.string() }), "GET", "/notifications/push-key"),
  savePush: (sub: PushSubscriptionJSON) => callVoid("POST", "/notifications/push-subscriptions", sub),
  removePush: (endpoint: string) => callVoid("DELETE", "/notifications/push-subscriptions", { endpoint }),
};

/** Where to send the browser to connect an app; it comes back to `returnTo` (a path in this app). */
export const connectUrl = (id: string, returnTo: string) => `${BASE}/connections/${id}/start?return_to=${encodeURIComponent(returnTo)}`;

/** Where a file can be downloaded, or viewed in the browser (inline). */
export const fileUrl = (sessionId: string, fileId: string, inline = false) => `${BASE}/sessions/${sessionId}/files/${fileId}${inline ? "?inline=1" : ""}`;
export const previewPdfUrl = (sessionId: string, fileId: string) => `${BASE}/sessions/${sessionId}/files/${fileId}/preview.pdf`;

export const listFiles = (sessionId: string) => call(ListFilesRes, "GET", `/sessions/${sessionId}/files`);

/** Uploads files with progress (fetch can't report upload progress, so this uses XHR). */
export function uploadFiles(sessionId: string, files: File[], onProgress?: (fraction: number) => void): Promise<FileInfo[]> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const fd = new FormData();
    for (const f of files) fd.append("file", f, f.name);
    xhr.open("POST", `${BASE}/sessions/${sessionId}/uploads`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(UploadRes.parse(body).items);
      const err = (body as { error?: { code: string; message: string } } | null)?.error;
      reject(new ApiError(xhr.status, err?.code ?? "http_error", err?.message ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Upload failed: can't reach the server."));
    xhr.send(fd);
  });
}

export function streamUrl(id: string, after: number): string {
  const base = BASE.startsWith("http") ? BASE.replace(/^http/, "ws") : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${BASE}`;
  return `${base}/sessions/${id}/stream?after=${after}`;
}
