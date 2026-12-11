/**
 * Runs the real server against a scripted fake model: no API key, no cost. For UI work and
 * browser tests. The fake plays one realistic job: looks for notes (and fails), asks who the
 * update is for, writes a file, checks it, asks to delete an old draft from your uploads (which
 * needs your approval), and reports back in markdown.
 *
 *   pnpm --filter @sf/server dev:fake        # API on :8787 (PORT to change)
 *
 * Uses the process sandbox, so its commands really run (they're harmless: write and count a file).
 */
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeModel, type FakeReply } from "../src/test/fakeModel";

const delayMs = Number(process.env.FAKE_DELAY_MS ?? 600);

function workspaceOf(body: Record<string, unknown>): string {
  const system = JSON.stringify(body.system ?? "");
  return /Your working folder is ([^\s".\\]+(?:\.[^\s".\\]+)*)/.exec(system)?.[1] ?? "/workspace";
}

/** How many tool results the conversation has: tells the script which step it's on. */
const step = (body: Record<string, unknown>) => (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;

function script(body: Record<string, unknown>): FakeReply {
  const ws = workspaceOf(body);
  const msgs = JSON.stringify(body.messages ?? []);
  const audience = /"Who is this update for\?\\?"=\\?"([^"\\]+)/.exec(msgs)?.[1] ?? "Leadership";
  switch (step(body)) {
    case 0:
      return { toolUse: { name: "Read", input: { file_path: `${ws}/uploads/meeting_notes.md` } } };
    case 1:
      return {
        toolUse: {
          name: "AskUserQuestion",
          input: {
            questions: [{
              question: "Who is this update for?",
              header: "Audience",
              multiSelect: false,
              options: [
                { label: "Leadership", description: "Short, decisions and risks first" },
                { label: "Whole team", description: "More detail on next steps" },
              ],
            }],
          },
        },
      };
    case 2:
      return {
        toolUse: {
          name: "Write",
          input: {
            file_path: `${ws}/outputs/project_update.md`,
            content: `# Project Atlas: weekly update\n\nFor: ${audience}\n\n## Summary\n\nBudget approved at $240,000. Launch moves to March 3, 2027.\n\n## Risks\n\n| Risk | Mitigation |\n|---|---|\n| Payments vendor slips again | Keep the fallback provider ready |\n| One QA person until January | Contract QA by December 20 |\n`,
          },
        },
      };
    case 3:
      return { toolUse: { name: "Bash", input: { command: "wc -w outputs/project_update.md" } } };
    case 4:
      return { toolUse: { name: "Bash", input: { command: "rm -f uploads/old_draft.md" } } };
    default: {
      const lastResult = msgs.slice(msgs.lastIndexOf("tool_result"));
      if (process.env.FAKE_DEBUG) console.log("last tool result:", lastResult.slice(0, 300));
      const declined = /Declined|Cancelled/.test(lastResult);
      return {
        text: `I couldn't find meeting notes in your uploads, so I worked from what I had and wrote the update for **${audience.toLowerCase()}**.\n\n**What's in it**\n\n- Budget approved at $240,000\n- Launch moves to **March 3, 2027**\n- Two risks, each with a mitigation\n\n| Section | Length |\n|---|---|\n| Summary | 2 lines |\n| Risks | table, 2 rows |\n\nIt's saved as \`outputs/project_update.md\`. ${declined ? "I kept your old draft, as you asked." : "I removed the old draft from your uploads."} Upload your notes and I'll fill in the details.`,
      };
    }
  }
}

const model = await startFakeModel((body) => script(body), { delayMs });
const dataDir = process.env.DATA_DIR ?? (await mkdtemp(path.join(os.tmpdir(), "sf-dev-fake-")));
Object.assign(process.env, {
  ANTHROPIC_API_KEY: "sk-fake-not-a-real-key",
  RELAY_UPSTREAM: model.url,
  SANDBOX_DRIVER: "process",
  DATA_DIR: dataDir,
  MODEL_MAIN: process.env.MODEL_MAIN || "claude-fake",
});
console.log(`fake model at ${model.url}; data in ${dataDir}`);
await import("../src/index");
