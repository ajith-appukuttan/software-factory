import type { BrowserFrame, TakeoverInput } from "@sf/shared";
import { useRef, useState } from "react";
import { api } from "../lib/api";

const KEYS = new Set(["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown"]);

/**
 * The agent handed the browser to the person (to sign in, solve a CAPTCHA, enter a card). The screen is
 * live and takes clicks, typing and scrolling; what they type goes to the page and isn't stored.
 */
export function HandoffCard(props: { sessionId: string; reason: string; ended?: "user" | "stopped"; frame?: BrowserFrame }) {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const typed = useRef("");
  const flushTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastScroll = useRef(0);

  if (props.ended) {
    return (
      <p className="border-l-2 border-rule pl-4 text-sm text-muted" data-testid="handoff-ended">
        {props.ended === "user" ? "You gave the browser back" : "The browser hand-off ended when the run stopped"}: <span className="text-ink-soft">{props.reason}</span>
      </p>
    );
  }

  const send = (input: TakeoverInput) =>
    api.browserInput(props.sessionId, input).catch((err) => setError(err instanceof Error ? err.message : "Couldn't reach the browser."));
  const flush = () => {
    clearTimeout(flushTimer.current);
    if (typed.current) {
      const text = typed.current;
      typed.current = "";
      void send({ kind: "type", text });
    }
  };

  return (
    <div className="needs-you" role="group" aria-label="The agent needs you in the browser" data-testid="handoff-card">
      <p className="text-base font-semibold leading-snug">Your turn in the browser</p>
      <p className="mt-1 text-ink-soft">{props.reason}</p>
      <p className="mt-2 text-sm text-muted">
        Click the screen, then type. Your clicks and keystrokes go straight to the page; nothing you type is saved or shown to the agent.
      </p>
      {props.frame ? (
        <div
          tabIndex={0}
          role="application"
          aria-label={`Live browser: ${props.frame.title || props.frame.url}. Click to interact, then type.`}
          data-testid="takeover-screen"
          className="mt-3 cursor-pointer overflow-hidden rounded-md border border-rule focus-visible:outline-2"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.focus();
            flush();
            void send({ kind: "click", x: Math.round(((e.clientX - r.left) / r.width) * 1280), y: Math.round(((e.clientY - r.top) / r.height) * 800) });
          }}
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key.length === 1) {
              e.preventDefault();
              typed.current += e.key;
              clearTimeout(flushTimer.current);
              flushTimer.current = setTimeout(flush, 120);
            } else if (KEYS.has(e.key)) {
              e.preventDefault();
              flush();
              void send({ kind: "key", key: e.key as Extract<TakeoverInput, { kind: "key" }>["key"] });
            }
          }}
          onWheel={(e) => {
            const now = Date.now();
            if (now - lastScroll.current < 150) return;
            lastScroll.current = now;
            void send({ kind: "scroll", dy: Math.max(-2000, Math.min(2000, Math.round(e.deltaY * 2))) });
          }}
        >
          <p className="truncate border-b border-rule bg-wash px-2.5 py-1.5 text-xs text-muted">{props.frame.url}</p>
          <img src={`data:image/jpeg;base64,${props.frame.jpeg}`} alt="" draggable={false} className="block aspect-[16/10] w-full select-none object-cover object-top" />
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">Waiting for the browser's screen…</p>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          disabled={done}
          onClick={() => {
            flush();
            setDone(true);
            api.browserDone(props.sessionId).catch((err) => {
              setDone(false);
              setError(err instanceof Error ? err.message : "Couldn't hand it back.");
            });
          }}
          className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel disabled:opacity-40"
        >
          {done ? "Handing back…" : "Done, give it back"}
        </button>
        {error && <span className="text-sm text-fail" role="alert">{error}</span>}
      </div>
    </div>
  );
}
