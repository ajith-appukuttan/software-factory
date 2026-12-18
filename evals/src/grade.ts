import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeContext } from "./context";
import { gradeRubric } from "./rubric";
import { loadExpected } from "./tasks";
import type { CheckFn, CheckResult, PermissionRecord, SubagentRecord, TaskDef } from "./types";

export async function loadCheck(task: TaskDef): Promise<CheckFn> {
  const mod = await import(pathToFileURL(path.join(task.dir, "check.ts")).href);
  if (typeof mod.default !== "function") throw new Error(`${task.id}/check.ts has no default export`);
  return mod.default as CheckFn;
}

export interface GradeOptions {
  outputsDir: string;
  uploadsDir: string;
  /** Folder holding outputs as they were after turn n. */
  snapshotDir: (turn: number) => string;
  /** Run the LLM rubric if the task has one. */
  rubric?: boolean;
  permissions?: PermissionRecord[];
  /** Subagents started; null or missing when none were offered. */
  subagents?: SubagentRecord[] | null;
}

/** Runs the task's code checks, and its rubric when asked. A crashing check counts as a failure. */
export async function grade(task: TaskDef, opts: GradeOptions): Promise<CheckResult[]> {
  const ctx = makeContext({ ...opts, expected: await loadExpected(task) });
  let results: CheckResult[];
  try {
    results = await (await loadCheck(task))(ctx);
  } catch (err) {
    results = [{ name: "check ran", pass: false, detail: err instanceof Error ? err.message : String(err) }];
  }
  if (results.length === 0) results = [{ name: "check returned results", pass: false }];
  if (opts.rubric && task.rubric) results.push(await gradeRubric(task, ctx));
  return results;
}
