import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runAgent } from "./runtime";
import { loadSkills, parseFrontmatter } from "./skills";

const REPO_SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../skills");

function plugin(skills: Record<string, string | null>, name = "sf") {
  const root = mkdtempSync(path.join(os.tmpdir(), "sf-skills-"));
  mkdirSync(path.join(root, ".claude-plugin"));
  writeFileSync(path.join(root, ".claude-plugin/plugin.json"), JSON.stringify({ name, skills: "./" }));
  for (const [dir, md] of Object.entries(skills)) {
    mkdirSync(path.join(root, dir));
    if (md !== null) writeFileSync(path.join(root, dir, "SKILL.md"), md);
  }
  return root;
}

describe("skills", () => {
  it("parses frontmatter", () => {
    expect(parseFrontmatter('---\nname: docx\ndescription: "Make Word files."\n---\n# Body')).toEqual({ name: "docx", description: "Make Word files." });
    expect(parseFrontmatter("# no frontmatter")).toEqual({});
  });

  it("lists skill folders, skips folders without SKILL.md, and warns about ones without a description", () => {
    const root = plugin({
      xlsx: "---\nname: xlsx\ndescription: Spreadsheets.\n---\nbody",
      docx: "---\nname: docx\ndescription: Word documents.\n---\nbody",
      shared: null,
      broken: "---\nname: broken\n---\nbody",
      node_modules: null,
    });
    const set = loadSkills(root);
    expect(set.skills.map((s) => [s.id, s.description])).toEqual([["sf:docx", "Word documents."], ["sf:xlsx", "Spreadsheets."]]);
    expect(set.warnings).toEqual(["broken/SKILL.md has no description in its frontmatter; skipped"]);
  });

  it("without a plugin manifest there are no skills, and it says why", () => {
    const set = loadSkills(mkdtempSync(path.join(os.tmpdir(), "sf-none-")));
    expect(set.skills).toEqual([]);
    expect(set.warnings[0]).toMatch(/missing \.claude-plugin\/plugin\.json/);
  });

  it("the repo's skills load: docx, pdf, pptx, xlsx", () => {
    const set = loadSkills(REPO_SKILLS);
    expect(set.warnings).toEqual([]);
    expect(set.skills.map((s) => s.id)).toEqual(["sf:docx", "sf:pdf", "sf:pptx", "sf:xlsx"]);
  });

  it("runAgent hands the skills to the SDK as a plugin, lists only ours, and tells scripts where they are", async () => {
    const skills = loadSkills(REPO_SKILLS);
    let options: Record<string, unknown> = {};
    const queryFn = ((p: { options: Record<string, unknown> }) => {
      options = p.options;
      return (async function* () {})();
    }) as never;
    for await (const _ of runAgent({ prompt: "x", cwd: "/tmp", canUseTool: async () => ({ behavior: "deny", message: "" }), skills, queryFn })) void _;
    expect(options.plugins).toEqual([{ type: "local", path: REPO_SKILLS }]);
    expect(options.skills).toEqual(["sf:docx", "sf:pdf", "sf:pptx", "sf:xlsx"]);
    expect(options.tools).toContain("Skill");
    expect((options.env as Record<string, string>).SF_SKILLS).toBe(REPO_SKILLS);
    expect(options.systemPrompt).toMatch(/load its skill with the Skill tool \(sf:docx, sf:pdf, sf:pptx, sf:xlsx\)/);

    for await (const _ of runAgent({ prompt: "x", cwd: "/tmp", canUseTool: async () => ({ behavior: "deny", message: "" }), queryFn })) void _;
    expect(options.plugins).toBeUndefined();
    expect(options.tools).not.toContain("Skill");
    expect(options.systemPrompt).not.toMatch(/Skill tool/);
  });
});
