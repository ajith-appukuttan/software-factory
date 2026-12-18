import { useState } from "react";
import { subagentEnded, type Subagent } from "../state/view";
import { Markdown } from "./Markdown";
import { ToolLog } from "./ToolLog";

const KIND: Record<string, [one: string, many: string]> = {
  researcher: ["Researcher", "researchers"],
  reviewer: ["Reviewer", "reviewers"],
  worker: ["Worker", "workers"],
};
const kindName = (type: string) => KIND[type]?.[0] ?? type.charAt(0).toUpperCase() + type.slice(1);

/** "7 researchers: 5 running, 2 waiting" or "3 helpers finished". */
function groupHeading(agents: Subagent[]): string {
  const types = new Set(agents.map((a) => a.type));
  const noun = types.size === 1 ? (KIND[agents[0]!.type]?.[1] ?? `${agents[0]!.type}s`) : "helpers";
  const running = agents.filter((a) => a.status === "running").length;
  const waiting = agents.filter((a) => a.status === "queued").length;
  const failed = agents.filter((a) => a.status === "failed" || a.status === "stopped").length;
  if (running || waiting) return `${agents.length} ${noun}: ${[running && `${running} running`, waiting && `${waiting} waiting`].filter(Boolean).join(", ")}`;
  return `${agents.length} ${noun} finished${failed ? `, ${failed} didn't` : ""}`;
}

/** Helpers the agent started (Stage 14): one folded card each, side by side when there are several. */
export function SubagentGroup({ agents }: { agents: Subagent[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section aria-label="Helpers" data-testid="subagent-group">
      {agents.length > 1 && <h3 className="mb-2 text-sm text-muted" data-testid="subagent-heading">{groupHeading(agents)}</h3>}
      <ul className={`grid gap-2 ${agents.length > 1 ? "sm:grid-cols-2" : ""}`}>
        {agents.map((a) => (
          <li key={a.id} className={open === a.id ? "sm:col-span-2" : ""}>
            <SubagentCard agent={a} open={open === a.id} onToggle={() => setOpen((o) => (o === a.id ? null : a.id))} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function SubagentCard({ agent: a, open, onToggle }: { agent: Subagent; open: boolean; onToggle: () => void }) {
  const steps = a.calls.length;
  const state =
    a.status === "queued" ? "Waiting to start"
    : a.status === "running" ? (steps ? `${steps} step${steps === 1 ? "" : "s"} so far` : "Starting")
    : a.status === "failed" ? "Failed"
    : a.status === "stopped" ? "Stopped"
    : `Done${steps ? `, ${steps} step${steps === 1 ? "" : "s"}` : ""}`;
  return (
    <div className={`rounded-md border bg-panel ${a.status === "running" ? "border-ink-soft" : "border-rule"}`} data-testid="subagent-card" data-status={a.status}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left">
        <StatusMark status={a.status} />
        <span className="min-w-0 flex-1">
          <span className="block text-sm">
            <span className="font-semibold">{kindName(a.type)}</span>
            {a.description && <span className="text-ink-soft">: {a.description}</span>}
          </span>
          <span className={`block text-xs ${a.status === "failed" ? "text-fail" : "text-muted"}`}>{state}</span>
        </span>
        <span aria-hidden className={`mt-0.5 text-xs text-muted transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}>›</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-rule px-3 py-3 text-sm" data-testid="subagent-details">
          {a.brief && (
            <div>
              <p className="mb-1 text-xs text-muted">What it was asked</p>
              <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-ink-soft">{a.brief}</p>
            </div>
          )}
          {steps > 0 && <ToolLog calls={a.calls} live={!subagentEnded(a)} />}
          {a.reason && <p className="text-muted">{a.reason}</p>}
          {a.summary && (
            <div>
              <p className="mb-1 text-xs text-muted">Its report</p>
              <div className="max-h-72 overflow-y-auto rounded bg-wash px-3 py-2" data-testid="subagent-report">
                <Markdown text={a.summary} />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatusMark({ status }: { status: Subagent["status"] }) {
  const base = "mt-[5px] inline-block size-2.5 shrink-0 rounded-full";
  if (status === "running") return <span aria-label="running" className={`${base} border-2 border-ink border-r-transparent animate-spin motion-reduce:animate-none`} />;
  if (status === "queued") return <span aria-label="waiting" className={`${base} border-2 border-rule`} />;
  if (status === "completed") return <span aria-label="done" className={`${base} bg-done`} />;
  if (status === "failed") return <span aria-label="failed" className="mt-px w-2.5 shrink-0 text-center text-sm font-bold leading-none text-fail">!</span>;
  return <span aria-label="stopped" className="mt-[9px] inline-block h-0.5 w-2.5 shrink-0 bg-muted" />;
}
