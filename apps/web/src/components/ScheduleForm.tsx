import { describeWhen, type ScheduleInput } from "@sf/shared";
import { useId, useMemo, useState } from "react";
import { timeZones, toInput, type FormValues, type Repeat } from "../lib/scheduleForm";

const REPEATS: [Repeat, string][] = [
  ["weekdays", "Every weekday"],
  ["daily", "Every day"],
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
  ["once", "Once"],
  ["custom", "Custom (cron)"],
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const field = "w-full rounded-md border border-rule bg-panel px-3 py-2 text-[0.9375rem] focus:border-ink focus:outline-none";
const label = "mb-1 block text-sm font-medium";

/** New or edit. The schedule is described in words as it's set, so what will happen is never a guess. */
export function ScheduleForm(props: {
  initial: FormValues;
  editing: boolean;
  emailAvailable: boolean;
  onSave: (input: ScheduleInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [v, setV] = useState(props.initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();
  const set = <K extends keyof FormValues>(k: K, value: FormValues[K]) => setV((x) => ({ ...x, [k]: value }));
  const zones = useMemo(() => timeZones(v.tz), [v.tz]);
  const parsed = toInput({ ...v, name: v.name || "x", prompt: v.prompt || "x" });
  const preview = "input" in parsed ? describeWhen(parsed.input.when, v.tz) : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = toInput(v);
    if ("error" in r) return setError(r.error);
    setSaving(true);
    setError(null);
    try {
      await props.onSave(r.input);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save it.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5 rounded-lg border border-rule bg-panel p-5" aria-label={props.editing ? "Edit scheduled task" : "New scheduled task"} data-testid="schedule-form">
      <div>
        <label htmlFor={`${id}-name`} className={label}>Name</label>
        <input id={`${id}-name`} className={field} value={v.name} maxLength={80} onChange={(e) => set("name", e.target.value)} placeholder="Weekly sales summary" />
      </div>

      <div>
        <label htmlFor={`${id}-prompt`} className={label}>What to do</label>
        <textarea id={`${id}-prompt`} className={`${field} min-h-28 resize-y`} value={v.prompt} maxLength={4000} onChange={(e) => set("prompt", e.target.value)}
          placeholder="Summarise last week's messages in Slack #sales: deals won, deals lost, anything blocked. Email the summary to me." />
        <p className="mt-1 text-sm text-muted">Each run starts fresh and can't see your other tasks, so include everything it needs: where to look, what to make, who it's for.</p>
      </div>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="sr-only">When</legend>
        <div>
          <label htmlFor={`${id}-repeat`} className={label}>Repeat</label>
          <select id={`${id}-repeat`} className={field} value={v.repeat} onChange={(e) => set("repeat", e.target.value as Repeat)}>
            {REPEATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>

        {v.repeat === "once" ? (
          <div>
            <label htmlFor={`${id}-once`} className={label}>Date and time</label>
            <input id={`${id}-once`} type="datetime-local" className={field} value={v.onceAt} onChange={(e) => set("onceAt", e.target.value)} />
          </div>
        ) : v.repeat === "custom" ? (
          <div>
            <label htmlFor={`${id}-cron`} className={label}>Cron expression</label>
            <input id={`${id}-cron`} className={`${field} font-mono text-sm`} value={v.cron} onChange={(e) => set("cron", e.target.value)} placeholder="0 9 * * 1-5" spellCheck={false} />
          </div>
        ) : (
          <div>
            <label htmlFor={`${id}-time`} className={label}>Time</label>
            <input id={`${id}-time`} type="time" className={field} value={v.time} onChange={(e) => set("time", e.target.value)} />
          </div>
        )}

        {v.repeat === "weekly" && (
          <div className="sm:col-span-2" role="group" aria-label="Days">
            <span className={label}>Days</span>
            <div className="flex flex-wrap gap-1.5">
              {DAY_NAMES.map((d, i) => {
                const on = v.days.includes(i);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => set("days", on ? v.days.filter((x) => x !== i) : [...v.days, i])}
                    className={`min-w-12 rounded-md border px-2.5 py-1.5 text-sm ${on ? "border-ink bg-ink text-panel" : "border-rule bg-panel hover:border-ink"}`}>
                    {d}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {v.repeat === "monthly" && (
          <div>
            <label htmlFor={`${id}-dom`} className={label}>Day of the month</label>
            <select id={`${id}-dom`} className={field} value={v.dayOfMonth} onChange={(e) => set("dayOfMonth", Number(e.target.value))}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
        )}

        <div className={v.repeat === "weekly" ? "" : "sm:col-span-2"}>
          <label htmlFor={`${id}-tz`} className={label}>Time zone</label>
          <select id={`${id}-tz`} className={field} value={v.tz} onChange={(e) => set("tz", e.target.value)}>
            {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </select>
        </div>
      </fieldset>

      <p className="text-sm" data-testid="schedule-preview" aria-live="polite">
        {preview ? <><span className="text-muted">Runs: </span>{preview}</> : <span className="text-muted">{"error" in parsed ? parsed.error : ""}</span>}
      </p>

      <fieldset>
        <legend className={label}>Tell me when a run finishes, fails or needs my OK</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-[0.9375rem]">
          <label className="flex items-center gap-2"><input type="checkbox" checked={v.push} onChange={(e) => set("push", e.target.checked)} className="size-4 accent-ink" /> In the browser</label>
          <label className={`flex items-center gap-2 ${props.emailAvailable ? "" : "text-muted"}`}>
            <input type="checkbox" checked={v.email && props.emailAvailable} disabled={!props.emailAvailable} onChange={(e) => set("email", e.target.checked)} className="size-4 accent-ink" /> By email
            {!props.emailAvailable && <span className="text-sm">(not set up on this server)</span>}
          </label>
        </div>
      </fieldset>

      {error && <p className="text-sm text-fail" role="alert">{error}</p>}

      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel disabled:opacity-50">
          {saving ? "Saving…" : props.editing ? "Save changes" : "Create scheduled task"}
        </button>
        <button type="button" onClick={props.onCancel} className="rounded-md border border-rule bg-panel px-4 py-2 text-sm hover:border-ink">Cancel</button>
      </div>
    </form>
  );
}
