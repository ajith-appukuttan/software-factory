/**
 * Skills end to end, no API key: the real runner and Agent SDK, a fake model. The model sees only the
 * skills' names and descriptions, loads the docx skill (its instructions arrive only then), builds a
 * Word file with the skill's helpers from a Bash command, and sends it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import type { AgentEvent } from "@sf/shared";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { FileStore } from "./files/store";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { startFakeModel } from "./test/fakeModel";

const BODY_MARK = "## Steps: a new document"; // a line from skills/docx/SKILL.md's body
const BUILD = `cat > scratch/build.js <<'JS'
const sf = require(process.env.SF_SKILLS + "/docx/scripts/build_docx.js");
sf.save(sf.document({ title: "Status", children: [sf.heading("Summary", 1), sf.para("All **green**.")] }), "outputs/status.docx");
JS
node scratch/build.js && ls outputs`;

const dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-skills-e2e-"));
const seen: { listed: boolean; bodyInContext: boolean }[] = [];
const model = await startFakeModel((body) => {
  const all = JSON.stringify(body.system ?? "") + JSON.stringify(body.messages);
  if (!(body.tools as unknown[] | undefined)?.length) return { text: "ok" }; // SDK side requests
  seen.push({ listed: all.includes("sf:docx") && all.includes("Make or edit Word documents"), bodyInContext: all.includes(BODY_MARK) });
  const results = (JSON.stringify(body.messages).match(/"tool_result"/g) ?? []).length;
  if (results === 0) return { toolUse: { name: "Skill", input: { skill: "sf:docx" } } };
  if (results === 1) return { toolUse: { name: "Bash", input: { command: BUILD, description: "Build the document" } } };
  if (results === 2) return { toolUse: { name: "mcp__sf__send_file", input: { path: "outputs/status.docx" } } };
  return { text: "Here's the status document." };
});
const stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });

afterAll(async () => {
  await stack.close();
  await model.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

describe("skills end to end", () => {
  it("lists skills up front, loads one on demand, and builds a file with its helpers", async () => {
    const bus = new EventBus(new MemoryEventStore());
    const files = new FileStore(path.join(dataDir, "files"));
    const svc = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes: stack.manager, files, model: "claude-fake" });
    const s = await svc.create("local", "Status doc");
    const done = new Promise<void>((resolve) => bus.subscribe(s.id, (e) => e.event.type === "status" && ["done", "error"].includes(e.event.state) && resolve()));
    await svc.send("local", s.id, { text: "Make a one-page status document.", attachments: [] });
    await done;

    const events = (await bus.replay(s.id, 0)).map((e) => e.event as AgentEvent);
    const calls = events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name);
    expect(calls).toEqual(["Skill", "Bash", "mcp__sf__send_file"]);
    const results = events.filter((e) => e.type === "tool_result") as { ok: boolean; summary: string }[];
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(results[1]!.summary).toContain("status.docx");

    // Names and descriptions from the start; the instructions only after loading.
    expect(seen[0]).toEqual({ listed: true, bodyInContext: false });
    expect(seen[1]).toMatchObject({ bodyInContext: true });

    const delivered = (await svc.listFiles("local", s.id)).find((f) => f.name === "status.docx");
    expect(delivered).toBeDefined();
    const z = await JSZip.loadAsync(await (await import("node:fs/promises")).readFile(files.get(s.id, delivered!.id)!.storagePath));
    const xml = await z.file("word/document.xml")!.async("string");
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain("green");
  }, 120_000);
});
