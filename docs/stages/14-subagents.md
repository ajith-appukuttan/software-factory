# Stage 14: Subagents

> **Phase:** Integrations · **Estimate:** 1 week · **Depends on:** 01, 04 · **Unblocks:** faster research, independent review

## Goal

The main agent can hand self-contained pieces of work to subagents that run in parallel with their own fresh context and return only a short report. One subagent type reviews high-stakes output without having seen how it was made.

## Why

- **Speed:** researching 5 companies one after another is slow; in parallel it's fast.
- **Context:** each subagent's pages of searching stay out of the main conversation, which keeps the main agent focused and cheaper.
- **Quality:** a reviewer that didn't produce the work catches mistakes the author misses.

## Design

```
main agent ──Task tool──► subagent "researcher" (MODEL_FAST, web tools) ─► report
           ──Task tool──► subagent "researcher"                          ─► report
           ──Task tool──► subagent "reviewer"   (MODEL_MAIN, read-only)   ─► findings
```

- Use the SDK's subagent support (the `agents` option and its built-in task/agent tool). Subagents run in the same sandbox and share `/workspace`, so they can write files the main agent reads.
- Events from a subagent carry `parentId` (the main agent's tool-call id), so the UI can nest them.

## Steps

### 1. Define subagents (`packages/agent/src/subagents.ts`)

```ts
export const agents = {
  researcher: {
    description: "Researches one well-defined question on the web and returns findings with sources. Use for parallel research.",
    prompt: `You research one question. Search, read original sources, and return:
- a 5–10 line summary of findings,
- a list of sources as [title](url),
- anything you couldn't confirm.
Write long notes to /workspace/scratch/research/<topic>.md, not in your reply.`,
    tools: ["web_search", "web_fetch", "Write", "Read"],
    model: process.env.MODEL_FAST,
  },
  reviewer: {
    description: "Independently checks a finished deliverable for errors. Use for numbers, citations, and anything going to a client.",
    prompt: `You review a deliverable you did not make. Check facts against sources, recompute numbers,
open the files and look at them. Return a list of concrete problems (file, location, what's wrong,
how to fix), or "No problems found." Do not edit the files.`,
    tools: ["Read", "Bash", "web_fetch"],
    model: process.env.MODEL_MAIN,
  },
  worker: {
    description: "Does one self-contained chunk of a larger job (e.g. process one file of many).",
    prompt: "Do exactly the task given. Write outputs where told. Reply with a 3-line summary.",
    tools: ["Read", "Write", "Edit", "Bash", "load_skill"],
    model: process.env.MODEL_FAST,
  },
};
```

Pass `agents` in the `query()` options. Check the exact option shape against the SDK docs for your version.

### 2. Main-agent guidance

```
Subagents:
- Use researcher subagents in parallel when a task has several independent questions
  (e.g. one per company). Give each a complete, self-contained brief.
- For anything with numbers or citations that will be shared, run a reviewer before finishing,
  then fix what it finds.
- Don't use subagents for small tasks; they cost time to start.
```

### 3. Events and nesting

In `toEvents`, SDK messages from a subagent include the parent tool-use id. Emit:

- `subagent_start { id: parentToolUseId, name, prompt }` when the task tool is called,
- the subagent's `tool_call`/`tool_result`/`task_update` with `parentId`,
- `subagent_done { id, summary }` with its final message.

### 4. UI

`SubagentCard` in the conversation: "🔎 Researcher: Acme pricing" with a spinner, a count of tool calls, and its own small task list. Folded by default; expand to see its steps. When several run at once, show them side by side as a group: "Running 4 researchers…".

### 5. Limits

- Max 5 subagents running at once per session (queue the rest).
- Per-subagent token budget (e.g. 200k input tokens); the relay enforces it with a sub-budget id in the token.
- Subagents can't start subagents (no `Task` tool in their tool list).
- Subagent permission requests go through the same engine; the approval card says which subagent asked.

## Files

- `packages/agent/src/subagents.ts`
- `packages/agent/src/toEvents.ts` (nesting)
- `apps/server/src/relay/budgets.ts`
- `apps/web/src/components/SubagentCard.tsx`

## Tests

- `toEvents` with recorded subagent runs → correct `parentId` and start/done events.
- Concurrency limit: 8 requested → 5 run, 3 queue.
- Reviewer has no `Write`/`Edit` (tool-list check).
- Eval `research-5-companies`: wall-clock time under 50% of the same task with subagents disabled; same or better pass rate.
- Eval `review-catches-error`: a seeded wrong total in a spreadsheet is found by the reviewer and fixed.

## Done when

- [ ] Parallel research finishes in under half the sequential time. (Eval ready; needs a live run.)
- [ ] The reviewer catches the seeded error in its eval. (Eval ready; needs a live run.)
- [x] Subagent work shows nested and folded in the UI.

## Risks

- **Cost growth:** fast model for researchers and workers; budgets per subagent.
- **Duplicate work:** the main agent must give each subagent a distinct brief; check in evals.
- **File clashes** when workers write the same file: tell each worker its own output path.

## As built

- **SDK subagents** (`agents` option, the `Agent` tool), defined in `packages/agent/src/subagents.ts`:
  - **researcher** (web search and fetch, read and write notes): only offered when web tools are on.
  - **worker** (files and shell, the same skills as the main agent).
  - **reviewer** (read, search, shell to recompute, web fetch): it has no Write or Edit.

  No subagent has the Agent tool, send_file, the browser, AskUserQuestion or the person's apps. Researchers
  and workers use `MODEL_FAST` when it's set; the reviewer uses the main model. Turn limits: 40 (researcher,
  reviewer) and 60 (worker). `SUBAGENTS=off` turns them off.
- **Foreground only.** This SDK runs subagents in the background by default, and the main agent then
  finished before their reports came back. `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` makes every subagent
  (and shell command) finish inside its turn. Several Agent calls in one turn still run at the same time.
- **Five at once:** `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` didn't limit subagents. Instead, a `PreToolUse`
  hook on the Agent tool waits for a free slot (`SubagentSlots`). The slot is freed by `PostToolUse` or
  `PostToolUseFailure`, by the call's result, or when the run ends. The permission check couldn't do this:
  the SDK doesn't call it for the Agent tool.
- **Budget per subagent** (default 200,000 tokens, `SUBAGENT_TOKEN_BUDGET`). It's enforced by counting the
  usage on each model response the subagent gets (each response counted once, at its final usage), and
  calling the SDK's `stopTask` when it goes over. The SDK's own progress count is the current context size,
  not tokens spent, so it couldn't be used. The plan's relay sub-budgets aren't needed. The card then says
  why it stopped, and the main agent carries on with what it has.
- **Events:**
  - Subagent steps are `tool_call`/`tool_result` with `parentId` (the Agent call).
  - `subagent_start` comes from the SDK's `task_started`. It can come well after the call when the
    subagent waited for a slot.
  - `subagent_done {status, summary, reason}` comes from `task_notification`.
  - A subagent's own text isn't shown; its report arrives as the Agent call's result.
  - Subagent steps don't change the main plan.
- **Approvals** go through the same policy. The SDK gives the subagent's id with each permission check, and
  the card says "Asked by Worker: Clean the data". The audit log records it too (`agent` column, migration 003).
- **UI:** `SubagentGroup`.
  - Helpers started together, or while others still run, form one group, with a heading such as
    "7 researchers: 5 running, 2 waiting".
  - Cards sit side by side on wide screens and are folded to kind, task and progress.
  - Opening a card shows its brief, its steps and its report.
  - Pages researchers read count as the answer's sources.
- **Tests:**
  - Unit: event mapping from recorded runs; the queue (8 requested → 5 run, 3 wait, in order); budget
    stopping; tool lists (no reviewer writes, no nesting).
  - Server: approvals name the subagent.
  - End to end with the real runner and SDK: seven researchers in one turn peak at exactly five, a worker's
    risky step asks and names it, the reviewer is offered no write tools, and a runaway subagent is
    stopped at its budget while the run finishes.
  - Browser test: the dev:fake competitors job (`pnpm --filter @sf/server dev:fake`, then "Research our three
    competitors' prices").
- **Evals:**
  - `research-5-companies`: compare `ms` with a `--no-subagents` run.
  - `review-catches-error`: a seeded wrong total in a colleague's draft.

  Not run here (they need a key and the web).
- **Cost shown in the side panel** comes from the SDK's result, which may not include subagents' spend. The
  relay's per-sandbox usage (Stage 03) counts everything.

## Next

[Stage 15: Scheduled tasks](./15-scheduled-tasks.md)
