import type { FastifyInstance } from "fastify";
import type { Envelope } from "@sf/shared";
import type { EventBus } from "../events/bus";
import { NotFoundError } from "../sessions/errors";
import type { SessionService } from "../sessions/service";

/** Close a socket whose client can't keep up; it reconnects with ?after= and replays. */
const MAX_BUFFERED = 1_000_000;

/**
 * GET /sessions/:id/stream?after=<seq> (WebSocket). Sends every event after `after`, then live
 * events, as JSON Envelopes. No event is lost or repeated between the replay and the live stream.
 * Also sends the browser's screens as { frame } messages (latest on connect, then each new one);
 * those aren't events: they're not stored, and a slow client simply skips frames.
 */
export function streamRoutes(app: FastifyInstance, deps: { sessions: SessionService; bus: EventBus }) {
  const { sessions, bus } = deps;

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/sessions/:id/stream", { websocket: true }, async (socket, req) => {
    const id = req.params.id;
    try {
      await sessions.require(req.userId, id);
    } catch (err) {
      socket.close(err instanceof NotFoundError ? 4404 : 1011, err instanceof NotFoundError ? "session not found" : "error");
      return;
    }
    const after = Math.max(0, Number(req.query.after ?? 0) || 0);

    let last = after;
    let live = false;
    const buffer: Envelope[] = [];
    const deliver = (env: Envelope) => {
      if (env.seq <= last) return; // already sent in the replay
      if (socket.readyState !== socket.OPEN) return;
      if (socket.bufferedAmount > MAX_BUFFERED) {
        socket.close(1013, "client too slow; reconnect with ?after=");
        return;
      }
      socket.send(JSON.stringify(env));
      last = env.seq;
    };

    // 1. Subscribe first and buffer, so events published during the replay aren't missed.
    const unsubscribe = bus.subscribe(id, (env) => (live ? deliver(env) : buffer.push(env)));
    const sendFrame = (frame: unknown) => {
      if (socket.readyState === socket.OPEN && socket.bufferedAmount < MAX_BUFFERED / 4) socket.send(JSON.stringify({ frame }));
    };
    const unsubscribeFrames = sessions.onBrowserFrame(id, sendFrame);
    socket.on("close", () => {
      unsubscribe();
      unsubscribeFrames();
      clearInterval(ping);
    });
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 25_000);

    // 2. Replay from the store, in pages.
    for (;;) {
      const page = await bus.replay(id, last, 1000);
      for (const env of page) deliver(env);
      if (page.length < 1000) break;
    }
    // 3. Flush whatever arrived meanwhile (skipping what the replay covered), then go live.
    for (const env of buffer.splice(0)) deliver(env);
    live = true;
    const latest = await sessions.browserFrame(req.userId, id).catch(() => undefined);
    if (latest) sendFrame(latest);
  });
}
