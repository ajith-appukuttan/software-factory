import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Composer } from "../components/Composer";
import { FilePreview } from "../components/FilePreview";
import { MessageList } from "../components/MessageList";
import { StatusBadge, statusLabel } from "../components/StatusBadge";
import { TicketPanel } from "../components/TicketPanel";
import { api, ApiError, uploadFiles } from "../lib/api";
import { notifyIfHidden } from "../lib/notifications";
import { useSessionStream } from "../state/store";
import { currentStep, openApprovals, openQuestions } from "../state/view";

export function Session() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ["session", id], queryFn: () => api.getSession(id!), enabled: !!id, retry: false });
  const { view, conn, frame } = useSessionStream(id);
  const [tab, setTab] = useState<"log" | "ticket">("log");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewFile = previewId ? view.files.find((f) => f.id === previewId) : undefined;

  const title = view.title ?? detail.data?.title ?? "Untitled task";
  const status = view.lastSeq > 0 ? view.status : (detail.data?.status ?? "idle");
  const live = status === "running" || status === "waiting";
  const remaining = view.tasks.filter((x) => x.status !== "completed").length;
  const waitingOn = openApprovals(view).length > 0 ? "approval" : openQuestions(view).length > 0 ? "question" : null;

  useEffect(() => {
    document.title = `${status === "waiting" ? "● Waiting for you · " : ""}${title} · Software Factory`;
    return () => {
      document.title = "Software Factory";
    };
  }, [status, title]);

  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["sessions"] });
  }, [status, view.title, qc]);

  // A new approval or question while the tab is in the background: a notification (if allowed).
  const asks = openApprovals(view).length + openQuestions(view).length;
  const seenAsks = useRef<number | null>(null);
  useEffect(() => {
    if (seenAsks.current !== null && asks > seenAsks.current) {
      void notifyIfHidden(`${title} needs you`, waitingOn === "approval" ? "The agent is waiting for your OK." : "The agent has a question.", `/s/${id}`);
    }
    if (conn === "open") seenAsks.current = asks;
  }, [asks, conn, id, title, waitingOn]);

  if (detail.error instanceof ApiError && detail.error.status === 404) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-lg font-medium">This task doesn't exist any more.</p>
        <button type="button" onClick={() => navigate("/")} className="rounded-md border border-ink px-3 py-1.5 text-sm">Start a new task</button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-rule bg-panel">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-3 md:flex-nowrap md:px-8">
            <TitleEditor id={id!} title={title} />
            <div className="flex min-w-0 items-center gap-3 md:ml-auto">
              <StatusBadge status={status} step={currentStep(view)} />
              {live && (
                <button type="button" onClick={() => void api.stop(id!)} className="rounded-md border border-rule bg-panel px-3 py-1 text-sm hover:border-ink">
                  Stop
                </button>
              )}
              <DeleteButton id={id!} />
            </div>
          </div>
          <div className={status === "running" ? "working-line" : "h-[2px]"} aria-hidden />
          <div className="flex gap-1 px-4 pb-2 md:hidden" role="tablist">
            {(["log", "ticket"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} type="button" onClick={() => setTab(t)} className={`rounded-md px-3 py-1 text-sm ${tab === t ? "bg-panel font-medium shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-muted"}`}>
                {t === "log" ? "Work" : `Plan and files${remaining ? ` (${remaining} left)` : ""}`}
              </button>
            ))}
          </div>
        </header>

        {detail.data?.scheduleId && (
          <div className="border-b border-rule bg-wash px-5 py-1.5 text-sm text-ink-soft md:px-8" data-testid="scheduled-banner">
            A schedule started this task, so it ran without you. <Link to="/schedules" className="underline underline-offset-2 hover:text-ink">See scheduled tasks</Link>
          </div>
        )}
        {conn === "reconnecting" && <div className="bg-wash px-5 py-1.5 text-center text-sm text-ink-soft" role="status">Connection lost. Reconnecting…</div>}

        <div className={`min-h-0 flex-1 flex-col ${tab === "log" ? "flex" : "hidden md:flex"}`}>
          {view.items.length === 0 && view.lastSeq === 0 && conn !== "open" ? (
            <div className="flex-1" />
          ) : (
            <MessageList
              sessionId={id!}
              files={view.files}
              onOpenFile={setPreviewId}
              items={view.items}
              status={status}
              onAnswer={(qid, answers) => api.answer(id!, qid, { answers })}
              onDecide={(aid, allow) => api.approve(id!, aid, allow)}
              onContinue={(name) => api.send(id!, { text: `I've connected ${name}. Please continue.`, attachments: [] })}
              frame={frame}
            />
          )}
          <div className="mx-auto w-full max-w-[46rem] px-5 pb-5 md:px-8">
            {status === "interrupted" && <ResumeBar onResume={() => api.send(id!, { text: "Continue where you left off.", attachments: [] })} />}
            <Composer
              onSend={(text, attachments) => api.send(id!, { text, attachments })}
              onUpload={(files, onProgress) => uploadFiles(id!, files, onProgress)}
              placeholder={live ? "Add to the task while it's working" : "Ask for changes or a follow-up"}
              hint={
                waitingOn === "approval" ? "Allow or decline the action above so the agent can continue."
                : waitingOn === "question" ? "Answer the question above so the agent can continue."
                : undefined
              }
            />
          </div>
        </div>
        <div className={`min-h-0 flex-1 overflow-y-auto md:hidden ${tab === "ticket" ? "block" : "hidden"}`}>
          <TicketPanel view={view} sessionId={id} onOpenFile={setPreviewId} frame={frame} />
        </div>
      </div>

      <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-rule bg-paper md:block lg:w-80" aria-label="Plan and files">
        <TicketPanel view={view} sessionId={id} onOpenFile={setPreviewId} frame={frame} />
      </aside>

      {previewFile && <FilePreview sessionId={id!} file={previewFile} onClose={() => setPreviewId(null)} />}

      <div aria-live="polite" className="sr-only">{statusLabel(status)}</div>
    </div>
  );
}

/** A run cut off by a server restart: its history and files are saved, and the agent can pick up where it stopped. */
function ResumeBar({ onResume }: { onResume: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      await onResume();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't resume.");
      setBusy(false);
    }
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-rule bg-panel px-4 py-3" data-testid="resume-bar">
      <p className="min-w-0 flex-1 text-sm text-ink-soft">Everything up to the restart is saved. Resume to let the agent pick up where it stopped.</p>
      <button type="button" disabled={busy} onClick={() => void resume()} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel disabled:opacity-40">
        {busy ? "Resuming…" : "Resume"}
      </button>
      {error && <p className="w-full text-sm text-fail" role="alert">{error}</p>}
    </div>
  );
}

function TitleEditor({ id, title }: { id: string; title: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const qc = useQueryClient();

  const save = async () => {
    setEditing(false);
    const t = value.trim();
    if (!t || t === title) return setValue(title);
    await api.renameSession(id, t);
    await qc.invalidateQueries({ queryKey: ["sessions"] });
  };

  return editing ? (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void save();
        if (e.key === "Escape") {
          setValue(title);
          setEditing(false);
        }
      }}
      aria-label="Task name"
      className="min-w-0 basis-full rounded border border-ink bg-panel px-2 py-0.5 text-lg font-semibold outline-none md:flex-1 md:basis-auto"
    />
  ) : (
    <h1 className="min-w-0 basis-full truncate text-lg font-semibold md:basis-auto">
      <button
        type="button"
        onClick={() => {
          setValue(title);
          setEditing(true);
        }}
        title="Rename" className="max-w-full truncate text-left hover:underline hover:decoration-rule hover:underline-offset-4">
        {title}
      </button>
    </h1>
  );
}

function DeleteButton({ id }: { id: string }) {
  const [confirming, setConfirming] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(t);
  }, [confirming]);

  return confirming ? (
    <button
      type="button"
      onClick={async () => {
        await api.deleteSession(id);
        await qc.invalidateQueries({ queryKey: ["sessions"] });
        navigate("/");
      }}
      className="rounded-md bg-fail px-3 py-1 text-sm font-medium text-panel"
    >
      Delete task and files
    </button>
  ) : (
    <button type="button" onClick={() => setConfirming(true)} className="rounded-md px-2 py-1 text-sm text-muted hover:text-fail">
      Delete
    </button>
  );
}
