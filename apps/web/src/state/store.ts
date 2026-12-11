import { useEffect } from "react";
import { create } from "zustand";
import type { Envelope } from "@sf/shared";
import { connectStream, type ConnState } from "../lib/stream";
import { applyEvent, emptyView, type SessionView } from "./view";

interface SessionsState {
  views: Record<string, SessionView>;
  conn: Record<string, ConnState>;
  apply: (id: string, env: Envelope) => void;
  setConn: (id: string, s: ConnState) => void;
  forget: (id: string) => void;
}

export const useSessions = create<SessionsState>((set) => ({
  views: {},
  conn: {},
  apply: (id, env) =>
    set((s) => {
      const prev = s.views[id] ?? emptyView();
      const next = applyEvent(prev, env);
      return next === prev ? s : { views: { ...s.views, [id]: next } };
    }),
  setConn: (id, c) => set((s) => (s.conn[id] === c ? s : { conn: { ...s.conn, [id]: c } })),
  forget: (id) =>
    set((s) => {
      const views = { ...s.views };
      delete views[id];
      return { views };
    }),
}));

/** Keeps the session's view in sync with its event stream while mounted. */
export function useSessionStream(id: string | undefined) {
  useEffect(() => {
    if (!id) return;
    const { apply, setConn } = useSessions.getState();
    return connectStream({
      sessionId: id,
      lastSeq: () => useSessions.getState().views[id]?.lastSeq ?? 0,
      onEvent: (env) => apply(id, env),
      onState: (s) => setConn(id, s),
    });
  }, [id]);
  const view = useSessions((s) => (id ? s.views[id] : undefined)) ?? EMPTY;
  const conn = useSessions((s) => (id ? s.conn[id] : undefined)) ?? "connecting";
  return { view, conn };
}

const EMPTY = emptyView();
