import { describe, expect, it } from "vitest";
import type { Schedule } from "@sf/shared";
import { blankForm, fromSchedule, toInput, type FormValues } from "./scheduleForm";

const NY = "America/New_York";
const v = (o: Partial<FormValues>): FormValues => ({ ...blankForm(NY, new Date("2026-12-17T15:00:00Z")), name: "Report", prompt: "Write it.", ...o });
const when = (o: Partial<FormValues>) => {
  const r = toInput(v(o));
  return "input" in r ? r.input.when : r.error;
};
const sched = (w: Schedule["when"]): Schedule => ({
  id: "sch_1", name: "Report", prompt: "Write it.", when: w, tz: NY, notify: { email: true, push: false }, enabled: true,
  nextRunAt: null, lastRunAt: null, runs: [], createdBySessionId: null, createdAt: "",
});

describe("schedule form", () => {
  it("turns the choices into cron in the schedule's zone", () => {
    expect(when({ repeat: "weekdays", time: "08:40" })).toEqual({ cron: "40 8 * * 1-5" });
    expect(when({ repeat: "daily", time: "17:05" })).toEqual({ cron: "5 17 * * *" });
    expect(when({ repeat: "weekly", time: "09:00", days: [5, 1] })).toEqual({ cron: "0 9 * * 1,5" });
    expect(when({ repeat: "monthly", time: "07:30", dayOfMonth: 15 })).toEqual({ cron: "30 7 15 * *" });
    expect(when({ repeat: "custom", cron: " 0  */6 * * * " })).toEqual({ cron: "0 */6 * * *" });
    expect(when({ repeat: "once", onceAt: "2026-12-18T09:00" })).toEqual({ runAt: "2026-12-18T14:00:00.000Z" });
    expect(when({ repeat: "once", onceAt: "2026-12-18T09:00", tz: "Europe/Paris" })).toEqual({ runAt: "2026-12-18T08:00:00.000Z" });
  });

  it("says what to fix", () => {
    expect(when({ repeat: "weekly", days: [] })).toBe("Pick at least one day.");
    expect(when({ repeat: "custom", cron: "0 9 * *" })).toMatch(/5 parts/);
    expect(toInput(v({ name: " " }))).toEqual({ error: "Give it a name." });
    expect(toInput(v({ prompt: "" }))).toEqual({ error: "Say what it should do." });
  });

  it("reads a schedule back into the same choices", () => {
    for (const o of [
      { repeat: "weekdays" as const, time: "08:40" },
      { repeat: "daily" as const, time: "17:05" },
      { repeat: "weekly" as const, time: "09:00", days: [1, 5] },
      { repeat: "monthly" as const, time: "07:30", dayOfMonth: 15 },
      { repeat: "once" as const, onceAt: "2026-12-18T09:00" },
    ]) {
      const input = (toInput(v(o)) as { input: { when: Schedule["when"] } }).input;
      expect(fromSchedule(sched(input.when)), o.repeat).toMatchObject(o);
    }
    expect(fromSchedule(sched({ cron: "0 */6 * * *" }))).toMatchObject({ repeat: "custom", cron: "0 */6 * * *", email: true, push: false });
  });
});
