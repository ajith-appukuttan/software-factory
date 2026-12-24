/**
 * Describing schedules in words, the same way everywhere (approval cards, the Schedules page, notifications).
 * Covers the shapes the form makes; anything else is shown as its cron expression.
 */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "8:40", "14:05" → "8:40 AM", "2:05 PM". */
export function clockTime(hour: number, minute: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** "America/New_York" → "New York". */
export function zoneLabel(tz: string): string {
  return (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

/** A cron expression in words, or null when it isn't one of the simple shapes. */
export function describeCron(cron: string): string | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (mon !== "*") return null;
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && dow === "*") return `Every hour at :${min.padStart(2, "0")}`;
  const every = /^\*\/(\d+)$/.exec(hour);
  if (/^\d+$/.test(min) && every && dom === "*" && dow === "*") return `Every ${every[1]} hours at :${min.padStart(2, "0")}`;
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour)) return null;
  const at = clockTime(Number(hour), Number(min));
  if (dom === "*" && dow === "*") return `Every day at ${at}`;
  if (dom === "*" && (dow === "1-5" || dow === "MON-FRI")) return `Weekdays at ${at}`;
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow)) {
    const days = dow.split(",").map((d) => DAYS[Number(d) % 7]!);
    return `Every ${days.length === 1 ? days[0] : `${days.slice(0, -1).join(", ")} and ${days.at(-1)}`} at ${at}`;
  }
  if (/^\d+$/.test(dom) && dow === "*") return `Monthly on the ${ordinal(Number(dom))} at ${at}`;
  return null;
}

/** "Weekdays at 8:40 AM (New York)", "Once on Dec 18, 2026, 9:00 AM (New York)". */
export function describeWhen(when: { cron: string } | { runAt: string }, tz: string): string {
  if ("cron" in when) return `${describeCron(when.cron) ?? `On the schedule "${when.cron}"`} (${zoneLabel(tz)})`;
  const d = new Date(when.runAt);
  if (Number.isNaN(d.getTime())) return `Once at ${when.runAt}`;
  const local = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
  return `Once on ${local} (${zoneLabel(tz)})`;
}

/**
 * A local date and time in a zone ("2026-12-18T09:00") as an instant. A string with its own offset or Z is
 * taken as is. Times that don't exist (skipped by DST) move forward an hour; ambiguous ones take the first.
 */
export function localToUtc(local: string, tz: string): Date | null {
  if (/(Z|[+-]\d\d:?\d\d)$/.test(local)) {
    const d = new Date(local);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?$/.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number, number, number];
  const wanted = Date.UTC(y, mo - 1, d, h, mi, s);
  // Try the zone's offsets from either side of the time; keep those that read back as the time asked for.
  const candidates = [...new Set([wanted - offsetMs(wanted - 12 * 3600_000, tz), wanted - offsetMs(wanted + 12 * 3600_000, tz)])].sort((a, b) => a - b);
  const exact = candidates.filter((t) => t + offsetMs(t, tz) === wanted);
  // Ambiguous (clocks go back): the first. Doesn't exist (clocks go forward): the later one, an hour on.
  return new Date(exact.length ? exact[0]! : candidates.at(-1)!);
}

function offsetMs(at: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at / 1000) * 1000;
}
