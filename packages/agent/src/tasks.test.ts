import { describe, expect, it } from "vitest";
import { TaskTracker } from "./tasks";

describe("TaskTracker", () => {
  it("builds the list from TaskCreate results and applies TaskUpdate", () => {
    const t = new TaskTracker();
    expect(t.onToolCall("u1", "TaskCreate", { subject: "Read the data", description: "", activeForm: "Reading the data" })).toBeNull();
    expect(t.onToolResult("u1", true, "Task #1 created successfully: Read the data")).toEqual([
      { id: "1", subject: "Read the data", status: "pending", activeForm: "Reading the data" },
    ]);
    t.onToolCall("u2", "TaskCreate", { subject: "Build the chart", description: "" });
    t.onToolResult("u2", true, "Task #2 created successfully: Build the chart");
    t.onToolCall("u3", "TaskUpdate", { taskId: "1", status: "in_progress" });
    t.onToolCall("u4", "TaskUpdate", { taskId: "1", status: "completed" }); // results can come later, in order
    expect(t.onToolResult("u3", true, "Updated task #1 status")!.map((x) => x.status)).toEqual(["in_progress", "pending"]);
    expect(t.onToolResult("u4", true, "Updated task #1 status")!.map((x) => x.status)).toEqual(["completed", "pending"]);
  });

  it("ignores failed calls and unknown ids", () => {
    const t = new TaskTracker();
    t.onToolCall("u1", "TaskCreate", { subject: "X", description: "" });
    expect(t.onToolResult("u1", false, "boom")).toBeNull();
    t.onToolCall("u2", "TaskUpdate", { taskId: "9", status: "completed" });
    expect(t.onToolResult("u2", true, "Updated task #9 status")).toBeNull();
    expect(t.onToolResult("never-called", true, "x")).toBeNull();
    expect(t.list()).toEqual([]);
  });

  it("removes deleted tasks and renames", () => {
    const t = new TaskTracker();
    t.onToolCall("a", "TaskCreate", { subject: "One", description: "" });
    t.onToolResult("a", true, "Task #1 created successfully: One");
    t.onToolCall("b", "TaskCreate", { subject: "Two", description: "" });
    t.onToolResult("b", true, "Task #2 created successfully: Two");
    t.onToolCall("c", "TaskUpdate", { taskId: "1", subject: "Uno", activeForm: "Doing uno" });
    t.onToolResult("c", true, "Updated task #1 subject, activeForm");
    t.onToolCall("d", "TaskUpdate", { taskId: "2", status: "deleted" });
    expect(t.onToolResult("d", true, "Updated task #2 status")).toEqual([{ id: "1", subject: "Uno", status: "pending", activeForm: "Doing uno" }]);
  });

  it("syncs from TaskList, keeping known activeForms", () => {
    const t = new TaskTracker();
    t.onToolCall("a", "TaskCreate", { subject: "Read", description: "", activeForm: "Reading" });
    t.onToolResult("a", true, "Task #1 created successfully: Read");
    t.onToolCall("l", "TaskList", {});
    expect(t.onToolResult("l", true, "#1 [completed] Read\n#2 [pending] Chart it")).toEqual([
      { id: "1", subject: "Read", status: "completed", activeForm: "Reading" },
      { id: "2", subject: "Chart it", status: "pending" },
    ]);
  });

  it("still understands TodoWrite (older SDKs)", () => {
    const t = new TaskTracker();
    expect(t.onToolCall("x", "TodoWrite", { todos: [{ content: "A", status: "in_progress", activeForm: "Doing A" }, { content: "bad", status: "weird" }] })).toEqual([
      { id: "1", subject: "A", status: "in_progress", activeForm: "Doing A" },
    ]);
  });
});
