import { useState } from "react";
import { activeVerb, isCodeTarget, toolLabel, wasBlocked } from "../lib/toolLabel";
import type { ToolCall } from "../state/view";

/** Consecutive tool calls as a quiet log. Long runs collapse to the latest entry. */
export function ToolLog({ calls, live }: { calls: ToolCall[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const collapsible = calls.length > 3;
  const shown = collapsible && !open ? calls.slice(-1) : calls;
  const failed = calls.filter((c) => c.result && !c.result.ok && !wasBlocked(c.result.summary)).length;

  return (
    <div className="border-l-2 border-rule pl-4" data-testid="tool-log">
      {collapsible && (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mb-1 text-sm text-muted hover:text-ink">
          {open ? "Show less" : `${calls.length} steps${failed ? `, ${failed} failed` : ""}. Show all`}
        </button>
      )}
      <ul className="space-y-0.5">
        {shown.map((c) => (
          <ToolRow key={c.id} call={c} live={live} />
        ))}
      </ul>
    </div>
  );
}

function ToolRow({ call, live }: { call: ToolCall; live: boolean }) {
  const [open, setOpen] = useState(false);
  const { verb, target } = toolLabel(call.name, call.input);
  const state = call.result ? (call.result.ok ? "ok" : wasBlocked(call.result.summary) ? "blocked" : "failed") : live ? "running" : "unknown";
  const shownVerb = state === "running" ? activeVerb(verb) : verb;
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group flex w-full items-baseline gap-2 py-0.5 text-left text-sm text-ink-soft hover:text-ink"
      >
        <RowMark state={state} />
        <span className={`shrink-0 ${state === "blocked" ? "text-muted line-through decoration-rule" : ""}`}>{shownVerb}</span>
        {target && " "}
        {target && <span className={`min-w-0 truncate ${isCodeTarget(call.name) ? "font-mono text-[0.8125rem]" : "font-medium"} ${state === "blocked" ? "text-muted line-through decoration-rule" : ""}`}>{target}</span>}
        {state === "failed" && <span className="shrink-0 text-fail"> failed</span>}
        {state === "blocked" && <span className="shrink-0 text-muted"> not run</span>}
      </button>
      {open && (
        <div className="mb-2 ml-5 mt-1 space-y-2 text-xs">
          <pre className="max-h-48 overflow-auto rounded bg-wash p-2 font-mono whitespace-pre-wrap break-words">{JSON.stringify(call.input, null, 2)}</pre>
          {call.result && (
            <pre className={`max-h-64 overflow-auto rounded p-2 font-mono whitespace-pre-wrap break-words ${call.result.ok || state === "blocked" ? "bg-wash" : "bg-fail/10 text-fail"}`}>
              {call.result.summary || "(no output)"}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

function RowMark({ state }: { state: "ok" | "failed" | "blocked" | "running" | "unknown" }) {
  if (state === "running") return <span aria-label="running" className="inline-block size-2 shrink-0 translate-y-[-1px] rounded-full border-[1.5px] border-ink border-r-transparent animate-spin" />;
  if (state === "failed") return <span aria-label="failed" className="w-2 shrink-0 text-center text-xs font-bold text-fail">!</span>;
  if (state === "blocked") return <span aria-label="not run" className="inline-block h-px w-2 shrink-0 translate-y-[-4px] bg-muted" />;
  if (state === "ok") return <span aria-label="done" className="inline-block size-1.5 shrink-0 translate-y-[-2px] rounded-full bg-done" />;
  return <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full bg-rule" />;
}
