import type { SessionView } from "../state/view";
import { formatBytes } from "./MessageList";

/** The job ticket: the agent's plan and what it has produced. */
export function TicketPanel({ view }: { view: SessionView }) {
  const done = view.tasks.filter((t) => t.status === "completed").length;
  return (
    <div className="flex flex-col gap-8 p-5" data-testid="ticket">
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
                <li key={t.id} className="flex items-start gap-2.5 text-sm">
                  <span aria-hidden className={`mt-1 inline-block size-3 shrink-0 rounded-sm border ${t.status === "completed" ? "border-done bg-done" : t.status === "in_progress" ? "border-ink border-dashed" : "border-muted"}`} />
                  <span className={t.status === "completed" ? "text-muted line-through decoration-rule" : t.status === "in_progress" ? "font-medium" : ""}>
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
          <p className="text-sm text-muted">Finished files appear here.</p>
        ) : (
          <ul className="space-y-1.5">
            {view.files.map((f) => (
              <li key={f.id} className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate font-medium">{f.name}</span>
                <span className="shrink-0 text-xs text-muted">{formatBytes(f.size)}</span>
              </li>
            ))}
          </ul>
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
