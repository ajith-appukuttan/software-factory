import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const SCHEDULE_TOOL = "mcp__sf__schedule_create";

/**
 * schedule_create: sets up a task that runs later or on a repeating schedule. It always asks the person
 * first (the policy's "ask" tier); the host creates it only after they allow it.
 */
export function scheduleToolDef(call: (input: Record<string, unknown>) => Promise<{ ok: boolean; content: string }>) {
  return tool(
    "schedule_create",
    "Schedule a task to run later, once or on a repeating schedule. The person approves it first. Each run " +
      "starts a fresh session with no memory of this conversation and nobody watching, so the prompt must stand on " +
      "its own: say exactly what to do, where the inputs are (which app, channel, folder or site), what to produce, " +
      'and who it\'s for. Never write "as discussed" or "this file". Repeating schedules run at most once an hour.',
    {
      name: z.string().min(1).max(80).describe('A short name, e.g. "Weekly sales summary"'),
      prompt: z.string().min(20).max(4000).describe("The complete, self-contained instructions for each run"),
      cron: z.string().max(100).optional().describe('For repeating runs: a 5-field cron in the time zone, e.g. "40 8 * * 1-5" for weekdays at 8:40'),
      run_at: z.string().max(40).optional().describe("For one run: the local date and time, e.g. 2026-12-18T09:00 (in the time zone)"),
      tz: z.string().min(1).max(64).describe("IANA time zone, e.g. America/New_York: the person's, unless they said otherwise"),
    },
    async (input) => {
      const r = await call(input);
      return { content: [{ type: "text" as const, text: r.content }], ...(r.ok ? {} : { isError: true }) };
    },
  );
}

/** Appended to the system prompt when a schedule started the run. */
export const UNATTENDED_PROMPT = `
This run was started by a schedule. Nobody is watching and nobody can answer questions now.
- Don't ask questions. Choose the most reasonable reading of the task, state it at the top of your
  final message, and continue.
- Do everything that's reversible. When you reach a step that can't be undone (sending, publishing,
  paying, deleting), request it normally: it waits for the person's approval. Then finish all the
  other work.
- End with a short summary: what you did, what's waiting for approval, anything odd. Its first two
  lines are what the person sees in the notification.
`;

/** The person's time zone and the time there now, so "tomorrow at 9" and "yesterday" mean theirs. */
export function timePrompt(tz: string | undefined, now = new Date()): string {
  if (!tz) return "";
  let local: string;
  try {
    local = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(now);
  } catch {
    return "";
  }
  return `\nThe person's time zone is ${tz}; it's now ${local} there.\n`;
}

/** Guidance for interactive runs that may offer to schedule. */
export const SCHEDULING_PROMPT = `
Scheduling:
- When the person wants something done later or regularly ("every Monday", "tomorrow at 9"), use
  schedule_create. Rewrite their request as a prompt that stands on its own, since each run starts
  fresh. Then tell them in one line what you scheduled.
`;
