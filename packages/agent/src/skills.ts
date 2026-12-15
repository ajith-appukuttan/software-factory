import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** A skill the agent can load: a folder with a SKILL.md, inside the skills plugin folder. */
export interface SkillMeta {
  /** Folder / frontmatter name, e.g. "docx". */
  name: string;
  /** What the Skill tool takes, e.g. "sf:docx" (plugin name, colon, skill name). */
  id: string;
  description: string;
  dir: string;
}

export interface SkillSet {
  /** The plugin folder handed to the SDK. */
  root: string;
  skills: SkillMeta[];
  /** Folders that look like skills but couldn't be used, with the reason. */
  warnings: string[];
}

/** The `name:` and `description:` lines of a SKILL.md's frontmatter (single-line values). */
export function parseFrontmatter(md: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]!] = kv[2]!.replace(/^(["'])(.*)\1$/, "$2").trim();
  }
  return out;
}

/**
 * Reads the skills folder: a Claude plugin (.claude-plugin/plugin.json names it) whose subfolders with
 * a SKILL.md are skills. Folders without one (shared scripts, node_modules) are not skills and are
 * skipped silently; a SKILL.md without a description is skipped with a warning.
 */
export function loadSkills(root: string): SkillSet {
  const warnings: string[] = [];
  const manifest = path.join(root, ".claude-plugin", "plugin.json");
  if (!existsSync(manifest)) return { root, skills: [], warnings: [`no skills plugin at ${root} (missing .claude-plugin/plugin.json)`] };
  const plugin = (JSON.parse(readFileSync(manifest, "utf8")) as { name?: string }).name ?? "sf";
  const skills: SkillMeta[] = [];
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith(".") || d.name === "node_modules") continue;
    const file = path.join(root, d.name, "SKILL.md");
    if (!existsSync(file)) continue;
    const fm = parseFrontmatter(readFileSync(file, "utf8"));
    const name = fm.name || d.name;
    if (!fm.description) {
      warnings.push(`${d.name}/SKILL.md has no description in its frontmatter; skipped`);
      continue;
    }
    skills.push({ name, id: `${plugin}:${name}`, description: fm.description, dir: path.join(root, d.name) });
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { root, skills, warnings };
}
