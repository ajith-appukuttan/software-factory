import { mdTable } from "../../src/context";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const e = ctx.expected as { event_date: string; start_date: string; owners: string[]; min_tasks: number; workstreams: string[] };
  const rows = mdTable(await ctx.readText("plan.md"));
  if (rows.length === 0) return [{ name: "plan has a markdown table", pass: false }];
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const dates = rows.every((r) => iso.test(r.start ?? "") && iso.test(r.end ?? "") && r.start! <= r.end!);
  const inWindow = rows.every((r) => r.start! >= e.start_date && r.end! <= e.event_date);
  const badOwners = rows.map((r) => r.owner ?? "").filter((o) => !o.split(/[,&/]| and /).map((s) => s.trim()).every((s) => e.owners.includes(s)));
  const tasks = rows.map((r) => (r.task ?? "").toLowerCase()).join(" | ");
  const missing = e.workstreams.filter((w) => !new RegExp(`\\b${w}`).test(tasks));
  const venue = rows.find((r) => /venue/i.test(r.task ?? ""));
  const reg = rows.find((r) => /registration/i.test(r.task ?? ""));
  const rehearsal = rows.find((r) => /rehears/i.test(r.task ?? ""));
  const weekBefore = new Date(Date.parse(e.event_date) - 7 * 86_400_000).toISOString().slice(0, 10);
  return [
    { name: "plan has a markdown table", pass: true },
    { name: `at least ${e.min_tasks} tasks`, pass: rows.length >= e.min_tasks, detail: `${rows.length}` },
    { name: "dates are valid YYYY-MM-DD and start ≤ end", pass: dates },
    { name: "all tasks between kickoff and event", pass: dates && inWindow },
    { name: "only listed owners", pass: badOwners.length === 0, detail: badOwners.join(", ") || undefined },
    { name: "every workstream covered", pass: missing.length === 0, detail: missing.join(", ") || undefined },
    { name: "venue booked before registration opens", pass: !!venue && !!reg && venue.end! <= reg.start! },
    { name: "rehearsal in the week before the event", pass: !!rehearsal && rehearsal.start! >= weekBefore && rehearsal.end! <= e.event_date },
  ];
};
export default check;
