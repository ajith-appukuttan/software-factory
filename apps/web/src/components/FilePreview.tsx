import { useEffect, useRef, useState } from "react";
import { fileUrl, previewPdfUrl } from "../lib/api";
import { formatBytes, parseCsv, previewMode, typeLabel } from "../lib/files";
import type { FileRef } from "../state/view";
import { Markdown } from "./Markdown";

/** Side drawer showing one file, the best way its type allows. Esc or Close dismisses it. */
export function FilePreview({ sessionId, file, onClose }: { sessionId: string; file: FileRef; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-30 flex justify-end" role="dialog" aria-modal="true" aria-label={`Preview of ${file.name}`}>
      <button type="button" aria-label="Close preview" tabIndex={-1} className="absolute inset-0 bg-ink/25" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-3xl flex-col border-l border-rule bg-panel shadow-2xl" data-testid="file-preview">
        <header className="flex items-center gap-3 border-b border-rule px-5 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">{file.name}</h2>
            <p className="text-sm text-muted">
              {typeLabel(file.mime, file.name)}, {formatBytes(file.size)} · {file.kind === "upload" ? "You uploaded this" : "From the agent"}
            </p>
          </div>
          <a href={fileUrl(sessionId, file.id)} download={file.name} className="rounded-md bg-ink px-3 py-1.5 text-sm font-medium text-panel">
            Download
          </a>
          <button ref={close} type="button" onClick={onClose} className="rounded-md border border-rule px-3 py-1.5 text-sm hover:border-ink">
            Close
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto bg-paper">
          <Body sessionId={sessionId} file={file} />
        </div>
      </div>
    </div>
  );
}

function Body({ sessionId, file }: { sessionId: string; file: FileRef }) {
  const mode = previewMode(file.mime);
  const inline = fileUrl(sessionId, file.id, true);
  switch (mode) {
    case "image":
      return <img src={inline} alt={file.name} className="mx-auto max-h-full max-w-full p-6" />;
    case "pdf":
      return <iframe src={inline} title={file.name} className="h-full w-full" />;
    case "office":
      return <OfficePreview url={previewPdfUrl(sessionId, file.id)} name={file.name} />;
    case "audio":
      return <audio src={inline} controls className="m-6 w-[calc(100%-3rem)]" />;
    case "video":
      return <video src={inline} controls className="mx-auto max-h-full max-w-full p-6" />;
    case "csv":
    case "markdown":
    case "text":
      return <TextPreview url={inline} mode={mode} />;
    default:
      return <Nothing text="There's no preview for this type of file. Download it to open it." />;
  }
}

/** Office files are converted to PDF on the server; that can take a few seconds the first time. */
function OfficePreview({ url, name }: { url: string; name: string }) {
  const [state, setState] = useState<"loading" | "ready" | { error: string }>("loading");
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let made: string | null = null;
    fetch(url)
      .then(async (r) => {
        if (!r.ok) {
          const body = (await r.json().catch(() => null)) as { error?: { message: string } } | null;
          throw new Error(body?.error?.message ?? "The preview couldn't be made.");
        }
        made = URL.createObjectURL(await r.blob());
        if (!cancelled) {
          setBlobUrl(made);
          setState("ready");
        }
      })
      .catch((err: unknown) => !cancelled && setState({ error: err instanceof Error ? err.message : "The preview couldn't be made." }));
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  if (state === "loading") return <Nothing text="Preparing a preview…" />;
  if (typeof state === "object") return <Nothing text={`${state.error} Download the file to open it.`} />;
  return (
    <div className="flex h-full flex-col">
      <p className="border-b border-rule bg-panel px-5 py-1.5 text-xs text-muted">Preview made with LibreOffice; it may look slightly different in Microsoft Office.</p>
      <iframe src={blobUrl!} title={name} className="min-h-0 w-full flex-1" />
    </div>
  );
}

function TextPreview({ url, mode }: { url: string; mode: "csv" | "markdown" | "text" }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then((t) => !cancelled && setText(t.length > 500_000 ? `${t.slice(0, 500_000)}\n…` : t))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [url]);
  if (error) return <Nothing text="The file couldn't be loaded. Download it to open it." />;
  if (text === null) return <Nothing text="Loading…" />;
  if (mode === "markdown") {
    return (
      <div className="min-h-full bg-panel p-8">
        <Markdown text={text} />
      </div>
    );
  }
  if (mode === "csv") {
    const rows = parseCsv(text, 501);
    const [head, ...body] = rows;
    return (
      <div className="p-4">
        <table className="min-w-full border-collapse bg-panel text-sm" data-testid="csv-table">
          <thead>
            <tr>{head?.map((h, i) => <th key={i} className="sticky top-0 border-b border-ink bg-panel px-3 py-1.5 text-left font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {body.slice(0, 500).map((r, i) => (
              <tr key={i} className="border-b border-rule">
                {r.map((c, j) => <td key={j} className="whitespace-nowrap px-3 py-1">{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 500 && <p className="mt-3 text-sm text-muted">Showing the first 500 rows. Download the file to see the rest.</p>}
      </div>
    );
  }
  return <pre className="min-h-full whitespace-pre-wrap break-words bg-panel p-6 font-mono text-sm">{text}</pre>;
}

const Nothing = ({ text }: { text: string }) => <p className="p-8 text-center text-sm text-muted">{text}</p>;
