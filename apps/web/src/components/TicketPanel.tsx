import type { BrowserFrame } from "@sf/shared";
import { BrowserPane } from "./BrowserPane";
import { fileUrl } from "../lib/api";
import { formatBytes, typeLabel } from "../lib/files";
import type { FileRef, SessionView } from "../state/view";

/** The job ticket: the agent's plan and what it has produced. */
export function TicketPanel({ view, sessionId, onOpenFile, frame }: { view: SessionView; sessionId?: string; onOpenFile?: (id: string) => void; frame?: BrowserFrame }) {
  const outputs = view.files.filter((f) => f.kind === "output");
  const uploads = view.files.filter((f) => f.kind === "upload");
  const done = view.tasks.filter((t) => t.status === "completed").length;
  return (
    <div className="flex flex-col gap-8 p-5" data-testid="ticket">
      {frame && <BrowserPane frame={frame} />}
      <section aria-labelledby="tasks-h">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 id="tasks-h" className="text-sm font-semibold">Plan</h2>
          {view.tasks.length > 0 && <span className="text-xs text-muted">{done} of {view.tasks.length} done</span>}
        </div>
        {view.tasks.length === 0 ? (
          <p className="text-sm text-muted">The agent lists its steps here for longer tasks.</p>
        ) : (
          <>
            <div className="mb-3 h-1 overflow-hidden rounded bg-wash">
              <div className="h-full bg-done transition-[width]" style={{ width: `${(done / view.tasks.length) * 100}%` }} />
            </div>
            <ol className="space-y-2">
              {view.tasks.map((t) => (
                <li key={t.id} className="flex items-start gap-2.5 text-sm" data-task-status={t.status}>
                  {t.status === "completed" ? (
                    <svg aria-hidden viewBox="0 0 12 12" className="mt-1 size-3 shrink-0 text-done">
                      <path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : (
                    <span aria-hidden className={`mt-1 inline-block size-3 shrink-0 rounded-sm border ${t.status === "in_progress" ? "border-ink bg-[linear-gradient(90deg,var(--color-ink)_50%,transparent_50%)]" : "border-muted"}`} />
                  )}
                  <span className="sr-only">{t.status === "completed" ? "Done:" : t.status === "in_progress" ? "In progress:" : "To do:"}</span>
                  <span className={t.status === "completed" ? "text-muted" : t.status === "in_progress" ? "font-medium" : ""}>
                    {t.status === "in_progress" && t.activeForm ? t.activeForm : t.subject}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <section aria-labelledby="files-h">
        <h2 id="files-h" className="mb-3 text-sm font-semibold">Files</h2>
        {view.files.length === 0 ? (
          <p className="text-sm text-muted">Finished files appear here. Attach your own with the message box.</p>
        ) : (
          <div className="space-y-4">
            <FileList title="From the agent" files={outputs} sessionId={sessionId} onOpen={onOpenFile} />
            <FileList title="Your files" files={uploads} sessionId={sessionId} onOpen={onOpenFile} />
          </div>
        )}
      </section>

      {view.usage.inputTokens > 0 && (
        <p className="text-xs text-muted">
          {(view.usage.inputTokens + view.usage.outputTokens).toLocaleString()} tokens
          {view.usage.costUsd > 0 && <>, about ${view.usage.costUsd.toFixed(view.usage.costUsd < 0.1 ? 3 : 2)}</>}
        </p>
      )}
    </div>
  );
}

function FileList({ title, files, sessionId, onOpen }: { title: string; files: FileRef[]; sessionId?: string; onOpen?: (id: string) => void }) {
  if (files.length === 0) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-xs text-muted">{title}</h3>
      <ul className="space-y-0.5">
        {files.map((f) => (
          <li key={f.id} className="group flex items-center gap-2 text-sm">
            <button type="button" onClick={() => onOpen?.(f.id)} className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left font-medium hover:bg-wash" title={`Preview ${f.name}`}>
              {f.name}
            </button>
            <span className="shrink-0 text-xs text-muted">{typeLabel(f.mime, f.name)}, {formatBytes(f.size)}</span>
            {sessionId && (
              <a href={fileUrl(sessionId, f.id)} download={f.name} aria-label={`Download ${f.name}`} className="shrink-0 rounded px-1 text-muted hover:text-ink">
                ↓
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
