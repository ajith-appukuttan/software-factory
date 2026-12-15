/**
 * Entry point inside the sandbox container:
 *   node --import tsx /opt/sf/sandbox/runner/src/main.ts
 * stdout is the protocol channel; logs go to stderr.
 */
import { existsSync } from "node:fs";
import { ensureWorkspace, loadSkills } from "@sf/agent";
import { runRunner } from "./runner";

// Anything else that writes to stdout would corrupt the protocol, so route console.log to stderr.
console.log = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(" ")}\n`);

const cwd = process.env.SF_WORKSPACE ?? "/workspace";
// A fresh workspace volume is empty: create uploads/, outputs/ and scratch/.
await ensureWorkspace(cwd);
// Skills: baked into the image at /skills; the process driver points SF_SKILLS at the repo's skills/.
const skillsRoot = process.env.SF_SKILLS ?? "/skills";
const skills = existsSync(skillsRoot) ? loadSkills(skillsRoot) : undefined;
for (const w of skills?.warnings ?? []) process.stderr.write(`[runner] skills: ${w}\n`);
await runRunner({ input: process.stdin, output: process.stdout, cwd, skills });
process.exit(0);
