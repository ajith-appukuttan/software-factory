/**
 * Runs the eval suite.
 *
 *   pnpm eval                          all tasks, once
 *   pnpm eval --filter csv-chart,docs  by id or tag
 *   pnpm eval --repeat 3               each task 3 times (agents vary)
 *   pnpm eval --dry-run                check the checks against golden outputs; no model calls
 *
 * Options: --concurrency N (default 2), --model ID, --no-rubric, --keep, --min-pass-rate 0.5,
 *          --no-skills (run without the skills in skills/, to measure what they add),
 *          --no-subagents (the main agent alone, to measure what subagents add),
 *          --no-web (no web tools; web_search needs BRAVE_API_KEY, web_fetch needs nothing)
 * Results go to evals/results/<timestamp>.json.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadSkills } from "@sf/agent";
import { BraveSearch, WebFetcher, WebTools } from "@sf/webtools";
import { printSummary, table } from "./report";
import { runTask } from "./runTask";
import { loadTasks, TASKS_DIR } from "./tasks";
import type { RunFile, TaskResult } from "./types";
import { validateTask } from "./validate";

const { values: args } = parseArgs({
  options: {
    filter: { type: "string" },
    repeat: { type: "string", default: "1" },
    concurrency: { type: "string", default: "2" },
    model: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    "no-rubric": { type: "boolean", default: false },
    "no-skills": { type: "boolean", default: false },
    "no-web": { type: "boolean", default: false },
    "no-subagents": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    "min-pass-rate": { type: "string" },
  },
});

const EVALS_DIR = path.dirname(TASKS_DIR);
const tasks = await loadTasks(args.filter?.split(",").map((s) => s.trim()).filter(Boolean));
if (tasks.length === 0) {
  console.error("No tasks match.");
  process.exit(1);
}

if (args["dry-run"]) {
  const vs = await Promise.all(tasks.map(validateTask));
  console.log(table([["task", "checks", "result"], ...vs.map((v) => [v.id, String(v.golden.length), v.ok ? "ok" : v.problems.join("; ")])]));
  const bad = vs.filter((v) => !v.ok).length;
  console.log(`\n${vs.length - bad}/${vs.length} tasks valid`);
  process.exit(bad ? 1 : 0);
}

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Add it to .env, or use --dry-run.");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = path.resolve(EVALS_DIR, "../tmp/evals", stamp);
const repeat = Math.max(1, Number(args.repeat));
const jobs = tasks.flatMap((t) => Array.from({ length: repeat }, (_, i) => ({ task: t, repeat: i + 1 })));
const model = args.model ?? process.env.MODEL_MAIN ?? "(sdk default)";

const fetcher = args["no-web"] ? undefined : new WebFetcher();
const web = fetcher && new WebTools({ fetcher, search: process.env.BRAVE_API_KEY ? new BraveSearch(process.env.BRAVE_API_KEY) : undefined });
if (web && !process.env.BRAVE_API_KEY) console.warn("BRAVE_API_KEY is not set: the agent can read pages but not search.");
const subagents = args["no-subagents"] ? undefined : { ...(process.env.MODEL_FAST ? { fastModel: process.env.MODEL_FAST } : {}) };
const skills = args["no-skills"] ? undefined : loadSkills(path.resolve(EVALS_DIR, "../skills"));
for (const w of skills?.warnings ?? []) console.warn(`skills: ${w}`);
// Scripts in the skills call soffice, pdftoppm and Python libraries: run evals where those exist (the sandbox image, CI).
console.log(`Running ${jobs.length} job(s) from ${tasks.length} task(s) with ${model}, ${skills ? `skills: ${skills.skills.map((s) => s.name).join(", ")}` : "no skills"}, ${subagents ? "subagents" : "no subagents"}…\n`);
const results: TaskResult[] = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const { task, repeat: r } = jobs[next++]!;
    const res = await runTask(task, {
      runDir, repeat: repeat > 1 ? r : 1, model: args.model, rubric: !args["no-rubric"], keep: args.keep, skills, web, subagents,
    });
    results.push(res);
    const mark = res.pass ? "✓" : res.status === "ok" ? "✗" : `✗ ${res.status}`;
    console.log(`${mark} ${task.id}${repeat > 1 ? ` #${r}` : ""} (${(res.ms / 1000).toFixed(0)}s)${res.workspace && !res.pass ? `  → ${res.workspace}` : ""}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(args.concurrency)) }, worker));
results.sort((a, b) => a.id.localeCompare(b.id) || a.repeat - b.repeat);

console.log(`\n${printSummary(results)}`);

const file: RunFile = { startedAt: new Date().toISOString(), gitSha: gitSha(), model, skills: skills ? skills.skills.map((s) => s.name) : [], web: web ? [...web.available()] : [], subagents: !!subagents, results };
await fetcher?.close();
await mkdir(path.join(EVALS_DIR, "results"), { recursive: true });
const out = path.join(EVALS_DIR, "results", `${stamp}.json`);
await writeFile(out, JSON.stringify(file, null, 2));
console.log(`Results: ${path.relative(process.cwd(), out)}`);

if (args["min-pass-rate"] !== undefined) {
  const rate = results.filter((r) => r.pass).length / results.length;
  if (rate < Number(args["min-pass-rate"])) process.exit(1);
}

function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: EVALS_DIR }).toString().trim();
  } catch {
    return "unknown";
  }
}
