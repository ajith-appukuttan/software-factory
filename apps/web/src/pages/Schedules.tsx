import { describeWhen, zoneLabel, type Schedule, type ScheduleInput } from "@sf/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ScheduleForm } from "../components/ScheduleForm";
import { StatusMark, statusLabel } from "../components/StatusBadge";
import { api, browserTimeZone } from "../lib/api";
import { pushState, turnOffPush, turnOnPush, type PushState } from "../lib/notifications";
import { blankForm, fromSchedule } from "../lib/scheduleForm";

/** "Fri, Dec 18, 9:00 AM", in the schedule's zone; the zone is named when it isn't the browser's. */
function when(iso: string, tz: string) {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  return tz === browserTimeZone() ? s : `${s} (${zoneLabel(tz)})`;
}

/** Tasks that run later or on a schedule: list, create, edit, pause, run now, delete. */
export function Schedules() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["schedules"], queryFn: api.listSchedules, refetchInterval: 15_000 });
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["schedules"] });
  const items = q.data?.items ?? [];

  const save = async (input: ScheduleInput) => {
    if (editing === "new") await api.createSchedule(input);
    else if (editing) await api.updateSchedule(editing.id, { name: input.name, prompt: input.prompt, when: input.when, tz: input.tz, notify: input.notify });
    setEditing(null);
    refresh();
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-5 py-8 md:px-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="text-2xl font-[680] tracking-tight">Scheduled tasks</h1>
          {editing === null && (
            <button type="button" onClick={() => setEditing("new")} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel">New scheduled task</button>
          )}
        </div>
        <p className="mt-1 max-w-[62ch] text-ink-soft">
          Tasks that run later or on a repeating schedule, without you watching. Each run is a new task in your list. It does everything
          that can be undone, and waits for your OK before anything that can't, like sending an email.
        </p>

        <PushPanel />

        {editing !== null && (
          <div className="mt-6">
            <ScheduleForm
              key={editing === "new" ? "new" : editing.id}
              initial={editing === "new" ? blankForm(browserTimeZone()) : fromSchedule(editing)}
              editing={editing !== "new"}
              emailAvailable={q.data?.channels.email ?? false}
              onSave={save}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}

        {q.isError && <p className="mt-6 text-fail">Can't load your scheduled tasks.</p>}
        {q.data && items.length === 0 && editing === null && (
          <p className="mt-8 text-muted">
            Nothing scheduled yet. Create one here, or ask in any task, for example "every Monday at 9, summarise last week's sales".
          </p>
        )}

        <ul className="mt-6 divide-y divide-rule border-y border-rule empty:hidden">
          {items.map((s) => (
            <ScheduleRow key={s.id} s={s} onEdit={() => setEditing(s)} onChange={refresh} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function ScheduleRow({ s, onEdit, onChange }: { s: Schedule; onEdit: () => void; onChange: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };
  const last = s.runs[0];
  const ended = "runAt" in s.when && s.lastRunAt;

  return (
    <li className="py-5" data-testid="schedule-row">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className={`text-base font-semibold ${s.enabled ? "" : "text-muted"}`}>{s.name}</h2>
          <p className="mt-0.5 text-ink-soft">{describeWhen(s.when, s.tz)}</p>
          <p className="mt-1.5 text-sm text-muted" data-testid="schedule-next">
            {!s.enabled ? "Paused" : s.nextRunAt ? <>Next run: <span className="text-ink">{when(s.nextRunAt, s.tz)}</span></> : ended ? "Done: it ran once" : "No more runs"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          aria-label={`${s.name}: ${s.enabled ? "on" : "paused"}`}
          disabled={busy !== null || (!!ended && !s.enabled)}
          onClick={() => void act("toggle", () => api.updateSchedule(s.id, { enabled: !s.enabled }))}
          className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors motion-reduce:transition-none disabled:opacity-40 ${s.enabled ? "bg-ink" : "bg-rule"}`}
        >
          <span aria-hidden className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-panel shadow transition-transform motion-reduce:transition-none ${s.enabled ? "translate-x-5" : ""}`} />
        </button>
      </div>

      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-muted hover:text-ink">What it does</summary>
        <p className="mt-1.5 max-w-[68ch] whitespace-pre-wrap text-ink-soft">{s.prompt}</p>
      </details>

      {last && (
        <div className="mt-3 text-sm">
          <p className="text-muted">Recent runs</p>
          <ul className="mt-1 space-y-1" data-testid="schedule-runs">
            {s.runs.slice(0, 5).map((r, i) => (
              <li key={`${r.at}-${i}`} className="flex items-center gap-2">
                {r.outcome === "started" && r.status ? <StatusMark status={r.status} /> : <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-rule" />}
                <span className="text-ink-soft">{when(r.at, s.tz)}</span>
                {r.outcome === "started" && r.sessionId ? (
                  <Link to={`/s/${r.sessionId}`} className="underline underline-offset-2 hover:text-ink">{r.status ? statusLabel(r.status) : "Open"}</Link>
                ) : (
                  <span className={r.outcome === "failed" ? "text-fail" : "text-muted"}>{r.outcome === "failed" ? "Couldn't start" : "Skipped"}{r.reason ? `: ${r.reason}` : ""}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p className="mt-2 text-sm text-fail" role="alert">{error}</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy !== null} onClick={() => void act("run", async () => navigate(`/s/${(await api.runSchedule(s.id)).sessionId}`))}
          className="rounded-md border border-rule bg-panel px-3 py-1.5 text-sm hover:border-ink disabled:opacity-40">
          {busy === "run" ? "Starting…" : "Run now"}
        </button>
        <button type="button" disabled={busy !== null} onClick={onEdit} className="rounded-md border border-rule bg-panel px-3 py-1.5 text-sm hover:border-ink disabled:opacity-40">Edit</button>
        <button type="button" disabled={busy !== null}
          onClick={() => confirm(`Delete "${s.name}"? Its past runs stay in your task list.`) && void act("delete", () => api.deleteSchedule(s.id))}
          className="rounded-md border border-rule bg-panel px-3 py-1.5 text-sm hover:border-fail hover:text-fail disabled:opacity-40">
          Delete
        </button>
      </div>
    </li>
  );
}

/** Notifications in this browser: asked for here, on a click, never on first visit. */
function PushPanel() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void pushState().then(setState, () => setState("unsupported"));
  }, []);
  if (state === null || state === "unsupported") return null;
  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      setState(await (state === "on" ? turnOffPush() : turnOnPush()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change notifications.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-rule bg-panel px-4 py-3 text-sm" data-testid="push-panel">
      <p className="min-w-0 flex-1">
        {state === "on" ? "This browser shows a notification when a scheduled run finishes, fails or needs your OK."
          : state === "blocked" ? "Notifications are blocked for this site. Allow them in your browser's site settings to hear about scheduled runs."
          : "Get a notification in this browser when a scheduled run finishes, fails or needs your OK."}
      </p>
      {state !== "blocked" && (
        <button type="button" onClick={() => void toggle()} disabled={busy} className="rounded-md border border-ink px-3 py-1.5 font-medium hover:bg-ink hover:text-panel disabled:opacity-40">
          {busy ? "One moment…" : state === "on" ? "Turn off" : "Turn on notifications"}
        </button>
      )}
      {error && <p className="w-full text-fail" role="alert">{error}</p>}
    </div>
  );
}
