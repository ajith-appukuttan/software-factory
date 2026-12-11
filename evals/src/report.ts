import type { TaskResult } from "./types";

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export interface TaskSummary {
  id: string;
  runs: number;
  passes: number;
  passRate: number;
  medianMs: number;
  costUsd: number;
  failures: string[];
}

export function summarise(results: TaskResult[]): { tasks: TaskSummary[]; passRate: number; costUsd: number; medianMs: number } {
  const byId = new Map<string, TaskResult[]>();
  for (const r of results) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
  const tasks = [...byId.entries()].map(([id, rs]) => {
    const passes = rs.filter((r) => r.pass).length;
    const failures = rs.flatMap((r) =>
      r.status !== "ok" ? [`${r.status}: ${r.error ?? ""}`] : r.checks.filter((c) => !c.pass).map((c) => c.name),
    );
    return {
      id, runs: rs.length, passes, passRate: passes / rs.length,
      medianMs: median(rs.map((r) => r.ms)), costUsd: rs.reduce((s, r) => s + r.costUsd, 0),
      failures: [...new Set(failures)],
    };
  });
  return {
    tasks,
    passRate: tasks.length ? tasks.reduce((s, t) => s + t.passRate, 0) / tasks.length : 0,
    costUsd: tasks.reduce((s, t) => s + t.costUsd, 0),
    medianMs: median(results.map((r) => r.ms)),
  };
}

export function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ")).join("\n");
}

export function printSummary(results: TaskResult[]): string {
  const s = summarise(results);
  const rows = [["task", "pass", "time", "cost", "failed checks"]];
  for (const t of s.tasks) {
    rows.push([
      t.id,
      t.runs > 1 ? `${t.passes}/${t.runs}` : t.passes ? "✓" : "✗",
      `${(t.medianMs / 1000).toFixed(0)}s`,
      `$${t.costUsd.toFixed(3)}`,
      t.failures.join("; ").slice(0, 80),
    ]);
  }
  const passed = s.tasks.filter((t) => t.passRate === 1).length;
  return `${table(rows)}\n\n${passed}/${s.tasks.length} tasks passed · pass rate ${(s.passRate * 100).toFixed(0)}% · cost $${s.costUsd.toFixed(3)} · median ${(s.medianMs / 1000).toFixed(0)}s`;
}
