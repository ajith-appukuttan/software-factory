import { useLayoutEffect, useRef, useState } from "react";
import type { FileInfo } from "@sf/shared";
import { formatBytes } from "../lib/files";

interface Pending {
  key: string;
  name: string;
  size: number;
  progress: number;
  status: "uploading" | "ready" | "error";
  info?: FileInfo;
  error?: string;
}

/**
 * Message box: Enter sends, Shift+Enter adds a line, grows with its content.
 * Files can be attached with the button, by dropping them on the box, or by pasting.
 */
export function Composer(props: {
  onSend: (text: string, attachmentIds: string[]) => Promise<void> | void;
  /** Uploads files and returns them; without it, attaching is off. */
  onUpload?: (files: File[], onProgress: (fraction: number) => void) => Promise<FileInfo[]>;
  placeholder?: string;
  hint?: string;
  autoFocus?: boolean;
  size?: "normal" | "large";
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);

  const uploading = pending.some((p) => p.status === "uploading");

  const attach = (files: File[]) => {
    if (!props.onUpload || files.length === 0) return;
    setError(null);
    // One request per file, so each has its own progress and its own error.
    for (const f of files) {
      const key = `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`;
      setPending((p) => [...p, { key, name: f.name, size: f.size, progress: 0, status: "uploading" }]);
      const update = (patch: Partial<Pending>) => setPending((p) => p.map((x) => (x.key === key ? { ...x, ...patch } : x)));
      props
        .onUpload([f], (fraction) => update({ progress: fraction }))
        .then(([info]) => update({ status: "ready", progress: 1, info, name: info?.name ?? f.name }))
        .catch((err: unknown) => update({ status: "error", error: err instanceof Error ? err.message : "Upload failed." }));
    }
  };

  const send = async () => {
    const t = text.trim();
    if (!t || sending || uploading) return;
    setSending(true);
    setError(null);
    try {
      await props.onSend(t, pending.filter((p) => p.status === "ready" && p.info).map((p) => p.info!.id));
      setText("");
      setPending([]);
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
      onDragOver={(e) => {
        if (!props.onUpload || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!props.onUpload) return;
        e.preventDefault();
        setDragging(false);
        attach([...e.dataTransfer.files]);
      }}
      className={`rounded-lg border bg-panel shadow-[0_1px_0_var(--color-rule)] focus-within:border-ink ${dragging ? "border-ink border-dashed bg-wash" : "border-rule"}`}
    >
      {pending.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Attached files">
          {pending.map((p) => (
            <li key={p.key} className={`relative flex max-w-64 items-center gap-2 overflow-hidden rounded-md border px-2.5 py-1 text-sm ${p.status === "error" ? "border-fail text-fail" : "border-rule bg-paper"}`} data-testid="attachment">
              {p.status === "uploading" && <span aria-hidden className="absolute inset-y-0 left-0 bg-wash" style={{ width: `${Math.round(p.progress * 100)}%` }} />}
              <span className="relative truncate">{p.name}</span>
              <span className="relative shrink-0 text-xs text-muted">{p.status === "uploading" ? `${Math.round(p.progress * 100)}%` : p.status === "error" ? "failed" : formatBytes(p.size)}</span>
              <button
                type="button"
                onClick={() => setPending((x) => x.filter((y) => y.key !== p.key))}
                aria-label={`Remove ${p.name}`}
                className="relative shrink-0 rounded px-1 text-muted hover:text-ink"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={ref}
        value={text}
        autoFocus={props.autoFocus}
        rows={large ? 3 : 1}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length && props.onUpload) {
            e.preventDefault();
            attach(files);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={dragging ? "Drop files to attach them" : (props.placeholder ?? "Describe the task")}
        aria-label="Message"
        className={`block w-full resize-none bg-transparent px-4 pt-3 outline-none placeholder:text-muted ${large ? "text-lg" : "text-base"}`}
      />
      <div className="flex items-center gap-3 px-3 pb-2.5 pt-1">
        {props.onUpload && (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-label="Choose files to attach"
              onChange={(e) => {
                attach([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => fileInput.current?.click()} className="shrink-0 rounded-md border border-rule px-2.5 py-1 text-sm text-ink-soft hover:border-ink hover:text-ink">
              Attach files
            </button>
          </>
        )}
        <span className={`min-w-0 flex-1 truncate text-xs ${error ? "text-fail" : "text-muted"}`}>
          {error ?? pending.find((p) => p.error)?.error ?? props.hint ?? "Enter to send, Shift+Enter for a new line"}
        </span>
        <button type="submit" disabled={!text.trim() || sending || uploading} className="shrink-0 rounded-md bg-ink px-3.5 py-1.5 text-sm font-medium text-panel disabled:opacity-30">
          {sending ? "Sending…" : uploading ? "Uploading…" : "Send"}
        </button>
      </div>
    </form>
  );
}
