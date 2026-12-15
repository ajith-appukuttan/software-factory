/**
 * Compares two eval runs task by task.
 *
 *   pnpm eval:compare results/before.json results/after.json
 */
import { readFile } from "node:fs/promises";
import { summarise, table } from "./report";
import type { RunFile } from "./types";

const skillsLabel = (r: RunFile) => (r.skills === undefined ? "skills: n/a" : r.skills.length ? `skills: ${r.skills.join(", ")}` : "no skills");

export function compareRuns(a: RunFile, b: RunFile): string {
  const sa = summarise(a.results);
  const sb = summarise(b.results);
  const ids = [...new Set([...sa.tasks, ...sb.tasks].map((t) => t.id))].sort();
  const pct = (x?: number) => (x === undefined ? "—" : `${Math.round(x * 100)}%`);
  const rows = [["task", "before", "after", "change"]];
  for (const id of ids) {
    const x = sa.tasks.find((t) => t.id === id)?.passRate;
    const y = sb.tasks.find((t) => t.id === id)?.passRate;
    const change = x === undefined || y === undefined ? "new/removed" : y > x ? "▲ better" : y < x ? "▼ worse" : "";
    rows.push([id, pct(x), pct(y), change]);
  }
  return [
    `before: ${a.gitSha} · ${a.model} · ${skillsLabel(a)} · ${a.startedAt}`,
    `after:  ${b.gitSha} · ${b.model} · ${skillsLabel(b)} · ${b.startedAt}`,
    "",
    table(rows),
    "",
    `pass rate ${pct(sa.passRate)} → ${pct(sb.passRate)} · cost $${sa.costUsd.toFixed(3)} → $${sb.costUsd.toFixed(3)} · median ${(sa.medianMs / 1000).toFixed(0)}s → ${(sb.medianMs / 1000).toFixed(0)}s`,
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [fa, fb] = process.argv.slice(2);
  if (!fa || !fb) {
    console.error("usage: pnpm eval:compare <before.json> <after.json>");
    process.exit(1);
  }
  const load = async (f: string) => JSON.parse(await readFile(f, "utf8")) as RunFile;
  console.log(compareRuns(await load(fa), await load(fb)));
}
