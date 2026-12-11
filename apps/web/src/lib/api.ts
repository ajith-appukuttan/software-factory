import {
  HealthRes, ListEventsRes, ListSessionsRes, SessionDetail, SessionSummary,
  type AnswerReq, type SendMessageReq,
} from "@sf/shared";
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

export const api = {
  health: () => call(HealthRes, "GET", "/health"),
  listSessions: () => call(ListSessionsRes, "GET", "/sessions"),
  createSession: (title?: string) => call(SessionSummary, "POST", "/sessions", title ? { title } : {}),
  getSession: (id: string) => call(SessionDetail, "GET", `/sessions/${id}`),
  renameSession: (id: string, title: string) => call(SessionSummary, "PATCH", `/sessions/${id}`, { title }),
  deleteSession: (id: string) => callVoid("DELETE", `/sessions/${id}`),
  events: (id: string, after = 0) => call(ListEventsRes, "GET", `/sessions/${id}/events?after=${after}`),
  send: (id: string, body: SendMessageReq) => callVoid("POST", `/sessions/${id}/messages`, body),
  stop: (id: string) => callVoid("POST", `/sessions/${id}/stop`),
  approve: (id: string, approvalId: string, allow: boolean) => callVoid("POST", `/sessions/${id}/approvals/${approvalId}`, { allow }),
  answer: (id: string, questionId: string, body: AnswerReq) => callVoid("POST", `/sessions/${id}/answers/${questionId}`, body),
};

export function streamUrl(id: string, after: number): string {
  const base = BASE.startsWith("http") ? BASE.replace(/^http/, "ws") : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${BASE}`;
  return `${base}/sessions/${id}/stream?after=${after}`;
}
