import { useState } from "react";

/**
 * The agent wants to do something that needs a yes: one action, described in plain words.
 * Hazard-striped because the run is paused until it's decided.
 */
export function ApprovalCard(props: {
  action: string;
  target: string;
  detail: string;
  decision?: { allow: boolean; by: "user" | "timeout" | "stopped" };
  /** Which subagent asked ("Worker: Clean the data"), when it wasn't the main agent. */
  by?: string;
  /** For a browser step: the page as the agent sees it (JPEG, base64). */
  image?: string;
  onDecide: (allow: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState<null | boolean>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  if (props.decision) {
    const { allow, by } = props.decision;
    const how = by === "timeout" ? "Declined: no answer in time" : by === "stopped" ? "Cancelled when the run stopped" : allow ? "You allowed" : "You declined";
    return (
      <div className={`border-l-2 pl-4 text-sm ${allow ? "border-ink" : "border-muted"}`} data-testid="approval-decided">
        <span className="text-muted">{how}</span> <span className="text-ink-soft">{props.action}</span>
        {props.target && <span className="font-semibold"> {props.target}</span>}
      </div>
    );
  }

  const decide = async (allow: boolean) => {
    setBusy(allow);
    setError(null);
    try {
      await props.onDecide(allow);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send your decision.");
      setBusy(null);
    }
  };

  const long = props.detail.length > 180;
  return (
    <div className="needs-you" role="group" aria-label="The agent is asking for your approval" data-testid="approval-card">
      {props.by && <p className="mb-1 text-sm text-muted" data-testid="approval-by">Asked by {props.by}</p>}
      <p className="text-base font-semibold leading-snug">{props.action}</p>
      {props.target && <p className="mt-1 break-words font-medium text-ink-soft">{props.target}</p>}
      {props.image && (
        <img src={`data:image/jpeg;base64,${props.image}`} alt="The page the agent is about to act on" className="mt-3 block aspect-[16/10] w-full rounded border border-rule object-cover object-top" data-testid="approval-screenshot" />
      )}
      {props.detail && (
        <div className="mt-2">
          <p className={`whitespace-pre-wrap break-words rounded bg-wash px-3 py-2 text-sm ${!showAll && long ? "line-clamp-3" : ""}`}>{props.detail}</p>
          {long && (
            <button type="button" onClick={() => setShowAll((s) => !s)} className="mt-1 text-xs text-muted hover:text-ink">
              {showAll ? "Show less" : "Show all"}
            </button>
          )}
        </div>
      )}
      <p className="mt-3 text-sm text-muted">{props.by ? "The helper" : "The agent"} will only do this if you allow it. Only this one action is affected.</p>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" disabled={busy !== null} onClick={() => void decide(true)} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel disabled:opacity-40">
          {busy === true ? "Allowing…" : "Allow"}
        </button>
        <button type="button" disabled={busy !== null} onClick={() => void decide(false)} className="rounded-md border border-rule bg-panel px-4 py-2 text-sm hover:border-ink disabled:opacity-40">
          {busy === false ? "Declining…" : "Decline"}
        </button>
        {error && <span className="text-sm text-fail">{error}</span>}
      </div>
    </div>
  );
}
