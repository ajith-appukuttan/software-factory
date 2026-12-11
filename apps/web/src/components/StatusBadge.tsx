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
export function StatusBadge({ status }: { status: SessionStatus }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink-soft" data-status={status}>
      <StatusMark status={status} />
      {LABEL[status]}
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
