import type { Task } from "@sf/shared";

type Status = Task["status"];
const STATUSES = new Set<string>(["pending", "in_progress", "completed"]);

/**
 * Follows the agent's checklist from its TaskCreate / TaskUpdate / TaskList calls.
 * The SDK assigns task ids and reports them only in the tool result ("Task #3 created
 * successfully: …"), so calls are remembered until their results arrive. Also understands the
 * older TodoWrite tool, which sends the whole list at once.
 */
export class TaskTracker {
  private tasks = new Map<string, Task>();
  private waiting = new Map<string, { name: string; input: Record<string, unknown> }>();

  /** Call for every tool call. Returns the new list if this call alone changes it (TodoWrite). */
  onToolCall(toolUseId: string, name: string, input: unknown): Task[] | null {
    const i = (input ?? {}) as Record<string, unknown>;
    if (name === "TodoWrite") return this.replaceFromTodos(i.todos);
    if (name === "TaskCreate" || name === "TaskUpdate" || name === "TaskList") this.waiting.set(toolUseId, { name, input: i });
    return null;
  }

  /** Call for every tool result. Returns the new list if it changed. */
  onToolResult(toolUseId: string, ok: boolean, text: string): Task[] | null {
    const call = this.waiting.get(toolUseId);
    if (!call) return null;
    this.waiting.delete(toolUseId);
    if (!ok) return null;

    if (call.name === "TaskCreate") {
      const id = /Task #([\w-]+) created/i.exec(text)?.[1];
      const subject = typeof call.input.subject === "string" ? call.input.subject : "";
      if (!id || !subject) return null;
      this.tasks.set(id, { id, subject: clip(subject), status: "pending", ...activeForm(call.input) });
      return this.list();
    }

    if (call.name === "TaskUpdate") {
      const id = String(call.input.taskId ?? "");
      const t = this.tasks.get(id);
      if (!t) return null;
      if (call.input.status === "deleted") {
        this.tasks.delete(id);
        return this.list();
      }
      const next: Task = { ...t };
      if (typeof call.input.status === "string" && STATUSES.has(call.input.status)) next.status = call.input.status as Status;
      if (typeof call.input.subject === "string" && call.input.subject) next.subject = clip(call.input.subject);
      Object.assign(next, activeForm(call.input));
      this.tasks.set(id, next);
      return this.list();
    }

    // TaskList: the SDK's own view is the truth; keep known activeForms.
    const rows = [...text.matchAll(/^#([\w-]+)\s+\[(pending|in_progress|completed)\]\s+(.+)$/gm)];
    if (rows.length === 0 && text.trim()) return null;
    const synced = new Map<string, Task>();
    for (const [, id, status, subject] of rows) {
      const known = this.tasks.get(id!);
      synced.set(id!, { ...known, id: id!, subject: clip(subject!.trim()), status: status as Status });
    }
    this.tasks = synced;
    return this.list();
  }

  list(): Task[] {
    return [...this.tasks.values()].slice(0, 50);
  }

  private replaceFromTodos(todos: unknown): Task[] | null {
    if (!Array.isArray(todos)) return null;
    this.tasks = new Map(
      todos
        .filter((t): t is { content: string; status: string; activeForm?: string } => !!t && typeof t.content === "string" && STATUSES.has(t.status))
        .slice(0, 50)
        .map((t, idx) => {
          const id = String(idx + 1);
          return [id, { id, subject: clip(t.content), status: t.status as Status, ...activeForm(t as Record<string, unknown>) }];
        }),
    );
    return this.list();
  }
}

const clip = (s: string) => s.slice(0, 200);
const activeForm = (i: Record<string, unknown>) => (typeof i.activeForm === "string" && i.activeForm ? { activeForm: clip(i.activeForm) } : {});
