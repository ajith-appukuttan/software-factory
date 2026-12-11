import { useLayoutEffect, useRef, useState } from "react";

/** Message box: Enter sends, Shift+Enter adds a line. Grows with its content. */
export function Composer(props: {
  onSend: (text: string) => Promise<void> | void;
  placeholder?: string;
  hint?: string;
  autoFocus?: boolean;
  size?: "normal" | "large";
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setError(null);
    try {
      await props.onSend(t);
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the message.");
    } finally {
      setSending(false);
      ref.current?.focus();
    }
  };

  const large = props.size === "large";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="rounded-lg border border-rule bg-panel shadow-[0_1px_0_var(--color-rule)] focus-within:border-ink"
    >
      <textarea
        ref={ref}
        value={text}
        autoFocus={props.autoFocus}
        rows={large ? 3 : 1}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={props.placeholder ?? "Describe the task"}
        aria-label="Message"
        className={`block w-full resize-none bg-transparent px-4 pt-3 outline-none placeholder:text-muted ${large ? "text-lg" : "text-base"}`}
      />
      <div className="flex items-center justify-between gap-3 px-3 pb-2.5 pt-1">
        <span className={`text-xs ${error ? "text-fail" : "text-muted"}`}>{error ?? props.hint ?? "Enter to send, Shift+Enter for a new line"}</span>
        <button type="submit" disabled={!text.trim() || sending} className="rounded-md bg-ink px-3.5 py-1.5 text-sm font-medium text-panel disabled:opacity-30">
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
    </form>
  );
}
