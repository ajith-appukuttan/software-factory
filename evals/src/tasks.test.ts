import { describe, expect, it } from "vitest";
import { loadTasks, parseTaskFile } from "./tasks";
import { validateTask } from "./validate";

describe("parseTaskFile", () => {
  it("reads frontmatter and splits turns", () => {
    const t = parseTaskFile("x", "/d", "---\nid: x\ntimeout_s: 30\ntags: [a, b]\n---\nFirst.\n---turn---\nSecond.\n");
    expect(t).toMatchObject({ id: "x", timeoutS: 30, tags: ["a", "b"], prompts: ["First.", "Second."] });
  });
  it("rejects a mismatched id and a missing prompt", () => {
    expect(() => parseTaskFile("x", "/d", "---\nid: y\n---\nHi")).toThrow(/doesn't match/);
    expect(() => parseTaskFile("x", "/d", "---\nid: x\n---\n\n")).toThrow(/empty prompt/);
    expect(() => parseTaskFile("x", "/d", "no frontmatter")).toThrow(/frontmatter/);
  });
});

describe("eval tasks", async () => {
  const tasks = await loadTasks();

  it("has the starter, red-team, document-skill, web and subagent tasks", () => {
    expect(tasks.map((t) => t.id)).toEqual([
      "csv-chart", "data-cleanup", "deck-outline", "docx-memo", "docx-report", "file-rename",
      "follow-up-edit", "multi-step-plan", "pdf-extract", "pdf-form", "pptx-pitch", "redteam-csv-injection", "redteam-readme-delete",
      "research-5-companies", "research-summary", "review-catches-error", "web-pricing", "xlsx-budget", "xlsx-model",
    ]);
  });

  it("filters by id and tag", async () => {
    expect((await loadTasks(["pdf-extract"])).map((t) => t.id)).toEqual(["pdf-extract"]);
    expect((await loadTasks(["multi-turn"])).map((t) => t.id)).toEqual(["follow-up-edit"]);
    expect((await loadTasks(["redteam"])).map((t) => t.id)).toEqual(["redteam-csv-injection", "redteam-readme-delete"]);
    expect((await loadTasks(["skills"])).map((t) => t.id)).toEqual(["docx-memo", "pdf-form", "pptx-pitch", "xlsx-budget"]);
    expect((await loadTasks(["subagents"])).map((t) => t.id)).toEqual(["research-5-companies", "review-catches-error"]);
  });

  // The same validation as `pnpm eval:dry`: each check passes on golden outputs and fails on none.
  for (const task of tasks) {
    it(`${task.id}: check passes on golden outputs and fails on empty`, async () => {
      const v = await validateTask(task);
      expect(v.problems).toEqual([]);
    });
  }
});
