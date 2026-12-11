import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { grade } from "./grade";
import type { CheckResult, TaskDef } from "./types";

export interface Validation {
  id: string;
  ok: boolean;
  golden: CheckResult[];
  emptyPasses: boolean;
  problems: string[];
}

/**
 * Checks the checks, without calling the model: every check must pass on the task's golden
 * outputs and must not pass on an empty outputs folder.
 */
export async function validateTask(task: TaskDef): Promise<Validation> {
  const problems: string[] = [];
  const goldenDir = path.join(task.dir, "golden");
  const turns = task.prompts.length;
  const golden = await grade(task, {
    outputsDir: path.join(goldenDir, `turn-${turns}`),
    uploadsDir: path.join(task.dir, "inputs"),
    snapshotDir: (n) => path.join(goldenDir, `turn-${n}`),
  });
  for (const c of golden.filter((c) => !c.pass)) problems.push(`golden fails "${c.name}"${c.detail ? `: ${c.detail}` : ""}`);

  const empty = await mkdtemp(path.join(os.tmpdir(), "sf-eval-empty-"));
  try {
    const res = await grade(task, { outputsDir: empty, uploadsDir: path.join(task.dir, "inputs"), snapshotDir: () => empty });
    const emptyPasses = res.every((c) => c.pass);
    if (emptyPasses) problems.push("passes with no outputs at all");
    return { id: task.id, ok: problems.length === 0, golden, emptyPasses, problems };
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
}
