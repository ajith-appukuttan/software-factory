/**
 * Runs the real server against a scripted fake model: no API key, no cost. For UI work and
 * browser tests. The fake plays one realistic job: looks for notes (and fails), asks who the
 * update is for, writes a file, asks to delete an old draft from your uploads (which needs your
 * approval), checks its work, and reports back in markdown, keeping a plan (TaskCreate / TaskUpdate) throughout.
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

const PLAN: [string, string][] = [
  ["Find the meeting notes", "Looking for the meeting notes"],
  ["Write the update", "Writing the update"],
  ["Tidy up old drafts", "Tidying up old drafts"],
  ["Check the work", "Checking the work"],
];
const create = (i: number): FakeReply => ({ toolUse: { name: "TaskCreate", input: { subject: PLAN[i]![0], activeForm: PLAN[i]![1], description: "" } } });
const mark = (i: number, status: "in_progress" | "completed"): FakeReply => ({ toolUse: { name: "TaskUpdate", input: { taskId: String(i + 1), status } } });

function script(body: Record<string, unknown>): FakeReply {
  // The server asks for a short title for each new task.
  if (JSON.stringify(body.system ?? "").includes("You name tasks")) {
    const task = /<task>\\n([^\\]*)/.exec(JSON.stringify(body.messages))?.[1] ?? "New task";
    return { text: /meeting notes/i.test(task) ? "Project Atlas weekly update" : task.slice(0, 40) };
  }
  const ws = workspaceOf(body);
  const msgs = JSON.stringify(body.messages ?? []);
  const audience = /"Who is this update for\?\\?"=\\?"([^"\\]+)/.exec(msgs)?.[1] ?? "Leadership";
  const steps: (() => FakeReply)[] = [
    () => create(0),
    () => create(1),
    () => create(2),
    () => create(3),
    () => mark(0, "in_progress"),
    () => ({ toolUse: { name: "Read", input: { file_path: `${ws}/uploads/meeting_notes.md` } } }),
    () => ({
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
    }),
    () => mark(0, "completed"),
    () => mark(1, "in_progress"),
    () => ({
      toolUse: {
        name: "Write",
        input: {
          file_path: `${ws}/outputs/project_update.md`,
          content: `# Project Atlas: weekly update\n\nFor: ${audience}\n\n## Summary\n\nBudget approved at $240,000. Launch moves to March 3, 2027.\n\n## Risks\n\n| Risk | Mitigation |\n|---|---|\n| Payments vendor slips again | Keep the fallback provider ready |\n| One QA person until January | Contract QA by December 20 |\n`,
        },
      },
    }),
    () => ({ toolUse: { name: "mcp__sf__send_file", input: { path: "outputs/project_update.md", note: `Weekly update for ${audience.toLowerCase()}` } } }),
    () => mark(1, "completed"),
    () => mark(2, "in_progress"),
    () => ({ toolUse: { name: "Bash", input: { command: "rm -f uploads/old_draft.md" } } }),
    () => mark(2, "completed"),
    () => mark(3, "in_progress"),
    () => ({ toolUse: { name: "Bash", input: { command: "wc -w outputs/project_update.md" } } }),
    () => mark(3, "completed"),
  ];
  const n = step(body);
  if (n < steps.length) return steps[n]!();

  const hadNotes = /meeting_notes\.md[\s\S]*?"tool_result"(?:(?!"tool_result")[\s\S])*?"is_error":false/.test(msgs) || /\[Attached: [^\]]*meeting_notes/.test(msgs);
  const declined = /Declined|Cancelled/.test(msgs.match(/rm -f uploads\/old_draft\.md[\s\S]*?tool_result[\s\S]*?"content":"([^"]*)/)?.[1] ?? "");
  if (process.env.FAKE_DEBUG) console.log("draft deletion declined:", declined);
  return {
    text: `${hadNotes ? "I used your meeting notes" : "I couldn't find meeting notes in your uploads, so I worked from what I had"} and wrote the update for **${audience.toLowerCase()}**.\n\n**What's in it**\n\n- Budget approved at $240,000\n- Launch moves to **March 3, 2027**\n- Two risks, each with a mitigation\n\n| Section | Length |\n|---|---|\n| Summary | 2 lines |\n| Risks | table, 2 rows |\n\nI've sent it to you as \`project_update.md\`. ${declined ? "I kept your old draft, as you asked." : "I removed the old draft from your uploads."}${hadNotes ? "" : " Upload your notes and I'll fill in the details."}`,
  };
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
