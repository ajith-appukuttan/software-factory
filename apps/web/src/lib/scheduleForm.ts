import { localToUtc, type Schedule, type ScheduleInput } from "@sf/shared";

export type Repeat = "weekdays" | "daily" | "weekly" | "monthly" | "once" | "custom";

/** What the form edits. Times are "HH:MM" in the schedule's zone; days are 0 (Sunday) to 6. */
export interface FormValues {
  name: string;
  prompt: string;
  repeat: Repeat;
  time: string;
  days: number[];
  dayOfMonth: number;
  /** For "once": "YYYY-MM-DDTHH:MM" in the zone. */
  onceAt: string;
  cron: string;
  tz: string;
  email: boolean;
  push: boolean;
}

export const blankForm = (tz: string, now = new Date()): FormValues => {
  const tomorrow = new Date(now.getTime() + 24 * 3600_000);
  return {
    name: "", prompt: "", repeat: "weekdays", time: "09:00", days: [1], dayOfMonth: 1,
    onceAt: `${localDate(tomorrow, tz)}T09:00`, cron: "0 9 * * 1-5", tz, email: false, push: true,
  };
};

/** The date in a zone as YYYY-MM-DD. */
function localDate(d: Date, tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** The local "YYYY-MM-DDTHH:MM" of an instant in a zone. */
export function localDateTime(iso: string, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const hm = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return { h: h ?? 9, m: m ?? 0 };
};

/** The form as the API takes it, or a message saying what to fix. */
export function toInput(v: FormValues): { input: ScheduleInput } | { error: string } {
  if (!v.name.trim()) return { error: "Give it a name." };
  if (!v.prompt.trim()) return { error: "Say what it should do." };
  const { h, m } = hm(v.time);
  let when: ScheduleInput["when"];
  switch (v.repeat) {
    case "weekdays":
      when = { cron: `${m} ${h} * * 1-5` };
      break;
    case "daily":
      when = { cron: `${m} ${h} * * *` };
      break;
    case "weekly":
      if (!v.days.length) return { error: "Pick at least one day." };
      when = { cron: `${m} ${h} * * ${[...v.days].sort((a, b) => a - b).join(",")}` };
      break;
    case "monthly":
      when = { cron: `${m} ${h} ${v.dayOfMonth} * *` };
      break;
    case "custom":
      if (v.cron.trim().split(/\s+/).length !== 5) return { error: "A cron expression has 5 parts: minute hour day month weekday." };
      when = { cron: v.cron.trim().replace(/\s+/g, " ") };
      break;
    case "once": {
      const at = localToUtc(v.onceAt, v.tz);
      if (!at) return { error: "Pick a date and time." };
      when = { runAt: at.toISOString() };
      break;
    }
  }
  return { input: { name: v.name.trim(), prompt: v.prompt.trim(), when, tz: v.tz, notify: { email: v.email, push: v.push }, enabled: true } };
}

/** An existing schedule back into the form: the matching preset, or custom. */
export function fromSchedule(s: Schedule): FormValues {
  const base = { ...blankForm(s.tz), name: s.name, prompt: s.prompt, tz: s.tz, email: s.notify.email, push: s.notify.push };
  if ("runAt" in s.when) return { ...base, repeat: "once", onceAt: localDateTime(s.when.runAt, s.tz) };
  const cron = s.when.cron;
  const f = cron.split(" ");
  const [min, hour, dom, mon, dow] = f;
  const simple = f.length === 5 && /^\d+$/.test(min!) && /^\d+$/.test(hour!) && mon === "*";
  const time = simple ? `${hour!.padStart(2, "0")}:${min!.padStart(2, "0")}` : base.time;
  if (simple && dom === "*" && dow === "1-5") return { ...base, repeat: "weekdays", time, cron };
  if (simple && dom === "*" && dow === "*") return { ...base, repeat: "daily", time, cron };
  if (simple && dom === "*" && /^[0-6](,[0-6])*$/.test(dow!)) return { ...base, repeat: "weekly", time, days: dow!.split(",").map(Number), cron };
  if (simple && /^\d+$/.test(dom!) && Number(dom) <= 28 && dow === "*") return { ...base, repeat: "monthly", time, dayOfMonth: Number(dom), cron };
  return { ...base, repeat: "custom", cron };
}

/** Time zones for the picker, with the current one first if it's missing. */
export function timeZones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [current, "UTC"];
  return all.includes(current) ? all : [current, ...all];
}
