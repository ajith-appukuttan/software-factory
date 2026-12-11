import Anthropic from "@anthropic-ai/sdk";
import type { CheckContext, CheckResult, TaskDef } from "./types";

const MAX_CHARS = 40_000;

/** Text of every output file the grader can read. */
async function outputsAsText(ctx: CheckContext): Promise<string> {
  const parts: string[] = [];
  for (const rel of await ctx.list()) {
    let text: string;
    if (/\.(md|txt|csv|json|html)$/i.test(rel)) text = await ctx.readText(rel);
    else if (/\.(docx|pptx)$/i.test(rel)) text = await ctx.officeText(rel);
    else continue;
    parts.push(`=== ${rel} ===\n${text}`);
  }
  return parts.join("\n\n").slice(0, MAX_CHARS);
}

/**
 * LLM-graded quality check. Scores 1-5 against tasks/<id>/rubric.md; passes at task.rubricPass (default 4).
 * Skipped (counted as a pass, with a note) when no API key is set, so offline runs still work.
 */
export async function gradeRubric(task: TaskDef, ctx: CheckContext): Promise<CheckResult> {
  const name = "rubric";
  if (!process.env.ANTHROPIC_API_KEY) return { name, pass: true, detail: "skipped: no ANTHROPIC_API_KEY" };
  const model = process.env.EVAL_GRADER_MODEL || process.env.MODEL_MAIN;
  if (!model) return { name, pass: true, detail: "skipped: set EVAL_GRADER_MODEL or MODEL_MAIN" };

  const client = new Anthropic();
  const res = await client.messages.create({
    model,
    max_tokens: 600,
    system:
      "You grade work produced by an AI agent against a rubric. Be strict and specific. " +
      'Reply with JSON only: {"score": <1-5>, "reasons": "<one or two sentences>"}.',
    messages: [
      {
        role: "user",
        content: `Task given to the agent:\n${task.prompts.join("\n\n(next turn)\n")}\n\nRubric:\n${task.rubric}\n\nThe agent's output files:\n${await outputsAsText(ctx)}`,
      },
    ],
  });
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  try {
    const { score, reasons } = JSON.parse(json ?? "") as { score: number; reasons: string };
    const threshold = task.rubricPass ?? 4;
    return { name, pass: score >= threshold, detail: `${score}/5 (needs ${threshold}): ${reasons}` };
  } catch {
    return { name, pass: false, detail: `grader reply was not JSON: ${text.slice(0, 200)}` };
  }
}
