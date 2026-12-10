# Stage 07: Task list panel

> **Phase:** MVP · **Estimate:** 0.5 week · **Depends on:** 05 · **Unblocks:** 15 (unattended runs report progress here)

## Goal

The agent keeps a visible checklist of its plan and ticks items off as it works. Someone who steps away can see at a glance what's done and what's left.

## Why

Agent runs take minutes. Without a plan on screen, users either watch every tool call or lose track. A task list turns a long log into a short status.

## Design

- Two custom tools in the runner, `task_create` and `task_update`, defined with the SDK's in-process MCP tool helper.
- The runner keeps the list in memory and emits the **whole list** in a `task_update` event after each change (simple for the UI; lists are short).
- The server saves the latest list in the `tasks` table (Stage 09) so the panel loads instantly.

```ts
type Task = { id: string; subject: string; description?: string; activeForm?: string;
              status: "pending" | "in_progress" | "completed"; position: number };
```

## Steps

### 1. Tools (`sandbox/runner/src/tools/tasks.ts`)

```ts
export const taskTools = (emit: (e: AgentEvent) => void) => {
  const tasks: Task[] = [];
  const publish = () => emit({ type: "task_update", tasks: structuredClone(tasks) });

  return [
    tool("task_create", "Add a step to your visible task list.",
      { subject: z.string().max(80), description: z.string().max(400).optional(), activeForm: z.string().max(80).optional() },
      async a => {
        const t = { id: String(tasks.length + 1), position: tasks.length, status: "pending" as const, ...a };
        tasks.push(t); publish();
        return text(`Created task ${t.id}`);
      }),

    tool("task_update", "Change a task's status or wording.",
      { id: z.string(), status: z.enum(["pending", "in_progress", "completed"]).optional(),
        subject: z.string().max(80).optional(), description: z.string().max(400).optional() },
      async a => {
        const t = tasks.find(x => x.id === a.id);
        if (!t) return text(`No task ${a.id}`, true);
        if (a.status === "in_progress") tasks.forEach(x => { if (x.status === "in_progress") x.status = "pending"; });
        Object.assign(t, a); publish();
        return text(`Updated task ${t.id}`);
      }),
  ];
};
```

Only one task can be `in_progress` at a time.

### 2. System-prompt guidance

```
Task list:
- For work with more than two steps, create a task list before starting.
  Keep it to 3–8 tasks written as outcomes ("Build revenue chart"), not tool calls.
- Mark a task in_progress when you start it and completed as soon as it's done.
- The last task is always "Check the work" (open the files, re-check numbers).
- Skip the list for quick questions.
```

### 3. Persistence

`task_update` events are saved like any other. Also upsert the list into `tasks` so `GET /sessions/:id` returns it without replaying events.

### 4. TaskPanel (`apps/web/src/components/TaskPanel.tsx`)

- Header: "Tasks" and progress "3 / 5" with a thin progress bar.
- Each row: ☐ pending · spinner + `activeForm` for in_progress ("Building chart…") · ☑ with muted strikethrough for completed.
- Click a row to show its description.
- When the run is done and all tasks are complete, collapse to "✓ 5 tasks done".
- On mobile, the Tasks tab shows a badge with the count of remaining tasks.

### 5. Header summary

`SessionHeader` shows the in-progress task next to the status badge ("● Running · Building chart…"), so the current step is visible from the chat view too.

## Files

- `sandbox/runner/src/tools/tasks.ts`
- `apps/server/src/agent/systemPrompt.ts` (additions)
- `apps/web/src/components/TaskPanel.tsx`, `SessionHeader.tsx`

## Tests

- Tool unit tests: create, update, only one in_progress, unknown id returns an error.
- Reducer: `task_update` replaces the list.
- Eval check: on the multi-step evals, a task list exists, ends all `completed`, and the last task mentions checking.

## Done when

- [ ] Multi-step evals show a task list that fills in live and ends complete.
- [ ] Quick questions don't create a list.
- [ ] The panel loads with the current list on page reload.

## Risks

- **Agent forgets to update:** the system prompt plus an eval check; if still unreliable, add a hook that reminds the agent after N tool calls without a task update.
- **Over-long lists:** cap at 12 tasks in the tool.

## Next

[Stage 08: Files: uploads, delivery, preview](./08-files.md)
