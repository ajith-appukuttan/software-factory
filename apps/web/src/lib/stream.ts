import { BrowserFrame, Envelope } from "@sf/shared";
import { streamUrl } from "./api";

export type ConnState = "connecting" | "open" | "reconnecting";

/**
 * Keeps a WebSocket to a session's event stream open. Reconnects with backoff and asks
 * for events after the last one received, so nothing is lost or repeated.
 */
export function connectStream(opts: {
  sessionId: string;
  lastSeq: () => number;
  onEvent: (env: Envelope) => void;
  /** The sandbox browser's latest screen (not an event: never replayed). */
  onFrame?: (f: BrowserFrame) => void;
  onState: (s: ConnState) => void;
  WebSocketImpl?: typeof WebSocket;
}): () => void {
  const WS = opts.WebSocketImpl ?? WebSocket;
  let ws: WebSocket | null = null;
  let attempt = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    if (closed) return;
    clearTimeout(timer);
    opts.onState(attempt === 0 ? "connecting" : "reconnecting");
    const socket = new WS(streamUrl(opts.sessionId, opts.lastSeq()));
    ws = socket;
    socket.onopen = () => {
      attempt = 0;
      opts.onState("open");
    };
    socket.onmessage = (m) => {
      const data = JSON.parse(String(m.data)) as { frame?: unknown };
      if (data && typeof data === "object" && "frame" in data) {
        const f = BrowserFrame.safeParse(data.frame);
        if (f.success) opts.onFrame?.(f.data);
        return;
      }
      const parsed = Envelope.safeParse(data);
      if (parsed.success) opts.onEvent(parsed.data);
      else console.warn("Ignoring malformed event", parsed.error);
    };
    socket.onclose = (ev) => {
      if (closed || ws !== socket) return;
      if (ev.code === 4404) return; // session is gone; don't retry
      opts.onState("reconnecting");
      const delay = Math.min(15_000, 400 * 2 ** attempt++) + Math.random() * 250;
      timer = setTimeout(open, delay);
    };
  };

  const onVisible = () => {
    if (!document.hidden && ws && ws.readyState === WS.CLOSED) {
      attempt = 0;
      open();
    }
  };
  document.addEventListener("visibilitychange", onVisible);
  open();

  return () => {
    closed = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
    ws?.close();
  };
}
