import { describe, expect, it } from "vitest";
import { toolLabel } from "./toolLabel";

describe("toolLabel", () => {
  it("reads like a sentence and hides the workspace prefix", () => {
    expect(toolLabel("Write", { file_path: "/workspace/outputs/report.docx" })).toEqual({ verb: "Wrote", target: "outputs/report.docx" });
    expect(toolLabel("Bash", { command: "python a.py\necho done" })).toEqual({ verb: "Ran", target: "python a.py" });
    expect(toolLabel("mcp__gmail__search_threads", {})).toEqual({ verb: "Used", target: "search threads (Gmail)" });
    expect(toolLabel("mcp__notion__notion-create-pages", {})).toEqual({ verb: "Used", target: "create pages (Notion)" });
    expect(toolLabel("Mystery", {})).toEqual({ verb: "Used Mystery" });
    expect(toolLabel("mcp__sf__send_file", { path: "outputs/report.docx" })).toEqual({ verb: "Sent", target: "outputs/report.docx" });
    expect(toolLabel("mcp__sf__web_search", { query: "acme pricing" })).toEqual({ verb: "Searched the web for", target: "acme pricing" });
    expect(toolLabel("mcp__sf__web_fetch", { url: "https://www.acme.example/pricing" })).toEqual({ verb: "Read", target: "acme.example/pricing" });
    expect(toolLabel("Skill", { skill: "sf:xlsx" })).toEqual({ verb: "Loaded guidance for", target: "Excel workbooks" });
    expect(toolLabel("Skill", { skill: "sf:custom" })).toEqual({ verb: "Loaded guidance for", target: "custom" });
  });
  it("handles a local workspace path from the process sandbox", () => {
    expect(toolLabel("Read", { file_path: "/tmp/data/sandboxes/s_1/workspace/uploads/a.csv" }).target).toBe("uploads/a.csv");
  });
});
