import type { SessionStatus } from "@sf/shared";

const LABEL: Record<SessionStatus, string> = {
  idle: "Ready",
  running: "Working",
  waiting: "Waiting for you",
  done: "Done",
  error: "Stopped by an error",
  interrupted: "Interrupted",
};

export function statusLabel(s: SessionStatus) {
  return LABEL[s];
}

/** A short status with a mark; yellow is reserved for "waiting for you". */
export function StatusBadge({ status, step }: { status: SessionStatus; step?: string | null }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-sm text-ink-soft" data-status={status}>
      <StatusMark status={status} />
      <span className="shrink-0">{LABEL[status]}</span>
      {status === "running" && step && (
        <span className="min-w-0 truncate text-muted" data-testid="current-step">
          {step}
        </span>
      )}
    </span>
  );
}

export function StatusMark({ status, className = "" }: { status: SessionStatus; className?: string }) {
  const base = `inline-block size-2.5 shrink-0 rounded-full ${className}`;
  switch (status) {
    case "waiting":
      return <span aria-hidden className={`${base} bg-attention ring-2 ring-ink/80`} />;
    case "running":
      return <span aria-hidden className={`${base} border-2 border-ink border-r-transparent animate-spin`} />;
    case "done":
      return <span aria-hidden className={`${base} bg-done`} />;
    case "error":
      return <span aria-hidden className={`${base} bg-fail`} />;
    default:
      return <span aria-hidden className={`${base} border border-muted`} />;
  }
}
