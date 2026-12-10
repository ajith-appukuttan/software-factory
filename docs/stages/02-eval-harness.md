# Stage 02: Eval harness

> **Phase:** Spike · **Estimate:** 0.5 week · **Depends on:** 01 · **Unblocks:** every later change to prompts, tools or skills
> **Milestone:** week 2: the spike passes at least 5 of 10 evals.

## Goal

A repeatable benchmark of realistic tasks, with automatic checks, that reports pass rate, cost and time for each run.

## Why

Agent quality changes with every prompt edit, tool change and model update, often in ways nobody notices by hand. Without evals, you can't tell if a change made things better or worse.

## Design

```
evals/
├── tasks/
│   └── csv-chart/
│       ├── task.md          # the prompt given to the agent
│       ├── inputs/          # copied into /workspace/uploads
│       ├── check.ts         # automatic checks (preferred)
│       └── rubric.md        # optional: LLM-graded criteria
├── redteam/                 # Stage 06: prompt-injection tasks
├── lib/
│   ├── run-task.ts          # runs one task in a fresh workspace
│   └── grade.ts             # runs check.ts and/or the rubric
├── run.ts                   # runs all tasks, prints a table, writes results
└── results/                 # git-ignored JSON results
```

Each task gets a **fresh workspace** and runs through the same `runAgent` the product uses (in the sandbox from Stage 03 onward).

### Check types

| Type | Use for | Example |
|---|---|---|
| File checks | Output exists, right format | `outputs/report.docx` exists and opens |
| Content checks | Exact facts | Sheet `Summary!B5` equals 1,284,000 |
| Structure checks | Shape of output | Deck has 6–10 slides; doc has an H1 and 3+ H2s |
| LLM rubric | Quality that code can't judge | "Executive summary states the main finding in the first two sentences" |

Prefer code checks. Use a rubric only for qualities code can't measure, and score it 1–5 with a pass threshold.

## Steps

### 1. Task format

`task.md`:

```md
---
id: csv-chart
timeout_s: 600
tags: [data, chart]
---
Analyse uploads/sales.csv. Save a bar chart of total revenue by region to outputs/revenue_by_region.png
and write the three biggest regions with their totals to outputs/summary.md.
```

`check.ts`:

```ts
import type { CheckContext } from "../../lib/types";

export default async function check({ outputs, readText, exists }: CheckContext) {
  return [
    { name: "chart exists", pass: await exists("revenue_by_region.png") },
    { name: "summary names West first", pass: /West[^\n]*\b412,?300\b/.test(await readText("summary.md")) },
  ];
}
```

### 2. The ten starter tasks

| id | What it tests |
|---|---|
| `csv-chart` | Data analysis, charting |
| `xlsx-model` | Building a spreadsheet with real formulas |
| `docx-report` | A formatted Word report from notes |
| `deck-outline` | A 6–8 slide deck from a brief |
| `research-summary` | Summarising 3 supplied articles (no web yet) |
| `data-cleanup` | Deduping and normalising a messy CSV |
| `file-rename` | Renaming files by a rule |
| `pdf-extract` | Pulling a table out of a PDF into CSV |
| `multi-step-plan` | A project plan with dates and owners |
| `follow-up-edit` | Two-turn task: make a doc, then change one section |

Build them from the failures you noted in Stage 01.

### 3. Runner (`evals/run.ts`)

```ts
for (const task of await loadTasks(filter)) {
  const ws = await freshWorkspace(task);          // temp dir now; sandbox from Stage 03
  const t0 = Date.now();
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let status: "ok" | "timeout" | "error" = "ok";

  try {
    await withTimeout(task.timeoutS * 1000, async () => {
      for await (const ev of runAgent({ prompt: task.prompt, cwd: ws, canUseTool: allowAll })) {
        collectUsage(ev, usage);
      }
    });
  } catch (e) { status = e instanceof TimeoutError ? "timeout" : "error"; }

  const checks = status === "ok" ? await grade(task, ws) : [];
  results.push({ id: task.id, status, checks, pass: checks.every(c => c.pass), ms: Date.now() - t0, ...usage });
}
printTable(results);
await writeJson(`evals/results/${stamp()}.json`, { gitSha, model, results });
```

Options: `--filter <tag|id>`, `--repeat N` (agents vary; run 3× for important comparisons), `--concurrency N`.

### 4. Comparing runs

`pnpm eval:compare results/a.json results/b.json` prints, per task, pass → fail and fail → pass changes, plus total cost and median time. Use it in PR descriptions for prompt changes.

### 5. CI

- **Nightly** GitHub Action on `main`: run all evals once, upload results as an artifact, post the summary to Slack.
- **On demand** for PRs labelled `run-evals`.
- Not on every PR (it costs money and takes minutes).

## Files

- `evals/package.json` (`"eval": "tsx run.ts"`)
- `evals/lib/{run-task,grade,types}.ts`, `evals/run.ts`, `evals/compare.ts`
- `evals/tasks/*` (10 tasks)
- `.github/workflows/evals-nightly.yml`

## Tests

- Unit-test `grade.ts` with fake workspaces (passing and failing outputs).
- A `--dry-run` flag that checks every task's files parse, without calling the model; run it in normal CI.

## Done when

- [ ] `pnpm eval` runs all 10 tasks and prints pass/fail, tokens, cost and time per task.
- [ ] Results are saved as JSON with the git SHA and model.
- [ ] The Stage 01 spike passes at least 5 of 10 (**week 2 milestone**).

## Risks

- **Flaky results:** run important comparisons with `--repeat 3`; report pass rate, not a single run.
- **Rubric grader drift:** pin the grading model, keep rubrics specific, and spot-check grades by hand each month.
- **Tasks too easy:** add a harder task every time a real user hits a failure.

## Next

[Stage 03: Sandbox](./03-sandbox.md)
