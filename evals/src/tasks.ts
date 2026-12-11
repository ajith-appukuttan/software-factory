import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import type { TaskDef } from "./types";

export const TASKS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tasks");

/**
 * task.md format: YAML frontmatter, then the prompt. A multi-turn task separates
 * turns with a line containing only "---turn---".
 */
export function parseTaskFile(id: string, dir: string, text: string): TaskDef {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${id}/task.md: missing frontmatter`);
  const meta = (parseYaml(m[1]!) ?? {}) as Record<string, unknown>;
  if (meta.id !== undefined && meta.id !== id) throw new Error(`${id}/task.md: id "${meta.id}" doesn't match folder`);
  const prompts = m[2]!
    .split(/^---turn---$/m)
    .map((p) => p.trim())
    .filter(Boolean);
  if (prompts.length === 0) throw new Error(`${id}/task.md: empty prompt`);
  return {
    id,
    dir,
    prompts,
    timeoutS: Number(meta.timeout_s ?? 600),
    tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
    rubricPass: meta.rubric_pass === undefined ? undefined : Number(meta.rubric_pass),
  };
}

export async function loadTasks(filter?: string[]): Promise<TaskDef[]> {
  const ids = (await readdir(TASKS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const tasks: TaskDef[] = [];
  for (const id of ids) {
    const dir = path.join(TASKS_DIR, id);
    const task = parseTaskFile(id, dir, await readFile(path.join(dir, "task.md"), "utf8"));
    const rubricPath = path.join(dir, "rubric.md");
    if (await stat(rubricPath).catch(() => null)) task.rubric = await readFile(rubricPath, "utf8");
    tasks.push(task);
  }
  if (!filter?.length) return tasks;
  return tasks.filter((t) => filter.some((f) => f === t.id || t.tags.includes(f)));
}

export async function loadExpected(task: TaskDef): Promise<Record<string, unknown>> {
  const p = path.join(task.dir, "expected.json");
  return JSON.parse(await readFile(p, "utf8").catch(() => "{}"));
}
