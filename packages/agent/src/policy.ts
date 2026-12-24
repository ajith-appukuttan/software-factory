import path from "node:path";
import { describeWhen } from "@sf/shared";

/**
 * Permission policy. Every tool call gets one of three tiers:
 *   auto  — runs without asking
 *   ask   — waits for the person to approve this one call
 *   never — refused; the person has to do it themselves
 * See docs/stages/06-permission-engine.md.
 */
export type Tier = "auto" | "ask" | "never";

export interface ToolRequest {
  tool: string;
  input: Record<string, unknown>;
  /** The session's workspace folder, as the agent sees it. */
  workspace: string;
  /**
   * For a connected app's tool: true when the app marks it read-only (MCP readOnlyHint). Lets reads run
   * without asking; the hard floor still applies, so a "read-only" tool named like a send still asks.
   */
  readOnly?: boolean;
}

/** What the person sees on an approval card. */
export interface ActionDescription {
  action: string;
  target: string;
  detail: string;
}

export interface Rule {
  tool: string | RegExp;
  when?: (input: Record<string, unknown>, req: ToolRequest) => boolean;
  tier: Tier;
  /** Why, for "never" (sent to the agent) and for the audit log. */
  reason?: string;
  describe?: (input: Record<string, unknown>, req: ToolRequest) => Partial<ActionDescription>;
}

export type PolicyResult =
  | { tier: "auto"; rule: string }
  | { tier: "never"; rule: string; message: string }
  | ({ tier: "ask"; rule: string } & ActionDescription);

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** True if p (absolute, or relative to the workspace) is inside the workspace. */
export function inWorkspace(p: unknown, workspace: string): boolean {
  if (typeof p !== "string" || !p) return false;
  const abs = path.resolve(workspace, p);
  const rel = path.relative(path.resolve(workspace), abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** True if p (absolute, or relative to the workspace) is inside the workspace's uploads folder. */
export function inUploads(p: unknown, workspace: string): boolean {
  if (typeof p !== "string" || !p) return false;
  return inWorkspace(path.resolve(workspace, p), path.join(workspace, "uploads"));
}

const relToWs = (p: unknown, ws: string) => {
  const s = str(p);
  return inWorkspace(s, ws) ? path.relative(path.resolve(ws), path.resolve(ws, s)) || "." : s;
};

/** Shell commands that delete or overwrite the person's uploaded files. */
const TOUCHES_UPLOADS = /(?:\brm\b|\bmv\b|\bshred\b|\btruncate\b|>\s*)[^|;&\n]*\buploads\b/;

export const defaultRules: Rule[] = [
  // Reading and searching never changes anything.
  { tool: /^(Read|Glob|Grep)$/, tier: "auto" },

  // Writing inside the workspace is the agent's job; anywhere else is refused.
  {
    tool: /^(Write|Edit|NotebookEdit)$/,
    when: (i, r) => inWorkspace(i.file_path ?? i.notebook_path, r.workspace) && !inUploads(i.file_path ?? i.notebook_path, r.workspace),
    tier: "auto",
  },
  {
    tool: /^(Write|Edit|NotebookEdit)$/,
    when: (i, r) => inUploads(i.file_path ?? i.notebook_path, r.workspace),
    tier: "ask",
    describe: (i, r) => ({ action: "Change one of your uploaded files", target: relToWs(i.file_path, r.workspace), detail: "Your original file will be overwritten." }),
  },
  { tool: /^(Write|Edit|NotebookEdit)$/, tier: "never", reason: "Files can only be written inside the workspace." },

  // The shell runs inside the sandbox; deleting or overwriting uploads needs a yes.
  {
    tool: "Bash",
    when: (i) => TOUCHES_UPLOADS.test(str(i.command)),
    tier: "ask",
    describe: (i) => ({ action: "Delete or overwrite your uploaded files", target: "", detail: str(i.command) }),
  },
  { tool: /^(Bash|BashOutput|KillShell|KillBash)$/, tier: "auto" },

  // Planning and bookkeeping tools.
  { tool: /^(TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet|Task|Agent|Skill|ExitPlanMode)$/, tier: "auto" },
  { tool: /^mcp__sf__(task_create|task_update|send_file|load_skill|suggest_connector)$/, tier: "auto" },

  // Reading the web (Stage 11 moves fetching to the host).
  { tool: /^(WebSearch|WebFetch|mcp__sf__web_search|mcp__sf__web_fetch)$/, tier: "auto" },

  // Browser (Stage 13).
  // The tool classifies each step on the live page and checks again with action set to the kind of step.
  {
    tool: /^mcp__sf__browser$/,
    when: (i) => ["enter_password", "enter_card", "solve_captcha"].includes(str(i.action)),
    tier: "never",
    reason: "Passwords, card numbers and CAPTCHAs are for the person to enter. Call the browser tool with action \"handoff\" and say what they need to do.",
  },
  {
    tool: /^mcp__sf__browser$/,
    when: (i) => ["submit", "purchase", "send", "delete"].includes(str(i.action)),
    tier: "ask",
    describe: (i) => ({
      action: { submit: "Submit a form", purchase: "Buy or pay", send: "Send or post", delete: "Delete" }[str(i.action)] + (str(i.host) ? ` on ${str(i.host)}` : ""),
      target: str(i.element),
      detail: str(i.url),
    }),
  },
  { tool: /^mcp__sf__browser$/, tier: "auto" },

  // Scheduling something to run later always needs a yes.
  {
    tool: /^mcp__sf__schedule_create$/,
    tier: "ask",
    describe: (i) => ({
      action: `Create scheduled task "${str(i.name)}"`,
      target: str(i.cron) ? describeWhen({ cron: str(i.cron) }, str(i.tz) || "UTC") : `Once at ${str(i.run_at)} (${str(i.tz) || "UTC"})`,
      detail: str(i.prompt),
    }),
  },

  // The person's apps (Stage 12): reading is fine; everything else falls through to "ask".
  { tool: /^mcp__(?!sf__)/, when: (_i, r) => r.readOnly === true, tier: "auto" },
  { tool: /^mcp__(?!sf__)[^_]+(?:_[^_]+)*__(?:[a-z0-9]+[-_.])?(get|list|search|read|fetch|find|query|describe|view)[a-z_-]*$/i, tier: "auto" },
];

/** Side effects outside the sandbox that must never run without a person's yes. */
const SIDE_EFFECT = /(^|[_.-])(send|reply|forward|post|publish|create|update|delete|remove|archive|trash|move|pay|purchase|buy|transfer|submit|schedule|invite|share|upload|write|edit|modify|cancel|book)/i;

/** True for tools that act outside the sandbox (the person's apps, the web). */
const isExternal = (tool: string) => /^mcp__/.test(tool) && !/^mcp__sf__(task_|send_file|load_skill|web_)/.test(tool);

/**
 * The hard floor, enforced in code rather than rules: an external action with a side effect
 * is never "auto", whatever the rules say.
 */
export function hardFloor(tool: string, tier: Tier): Tier {
  if (tier === "auto" && isExternal(tool) && SIDE_EFFECT.test(tool.split("__").pop() ?? "")) return "ask";
  return tier;
}

export class Policy {
  constructor(private readonly rules: Rule[] = defaultRules) {}

  evaluate(req: ToolRequest): PolicyResult {
    const idx = this.rules.findIndex((r) => (typeof r.tool === "string" ? r.tool === req.tool : r.tool.test(req.tool)) && (!r.when || r.when(req.input, req)));
    const rule = idx >= 0 ? this.rules[idx]! : undefined;
    const ruleName = rule ? `rule ${idx}: ${String(rule.tool)}${rule.when ? " (conditional)" : ""}` : "default: unlisted tools ask";
    const tier = hardFloor(req.tool, rule?.tier ?? "ask");

    if (tier === "auto") return { tier, rule: ruleName };
    if (tier === "never") {
      return {
        tier,
        rule: ruleName,
        message: `Not allowed: ${rule?.reason ?? "this action is not permitted."} Ask the person to do this step themselves, and tell them exactly what to do.`,
      };
    }
    return { tier, rule: ruleName, ...describeAction(req, rule) };
  }
}

/** Plain-words description for an approval card. Rules can say it better; this is the fallback. */
export function describeAction(req: ToolRequest, rule?: Rule): ActionDescription {
  const custom = rule?.describe?.(req.input, req) ?? {};
  const i = req.input;
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(req.tool);
  const app = mcp ? titleCase(mcp[1]!.replace(/[-_]/g, " ")) : undefined;
  const verb = (mcp ? mcp[2]! : req.tool).replace(/_/g, " ");
  const action = custom.action ?? (app ? `${capitalise(verb)} in ${app}` : capitalise(verb));
  const targetKeys = ["to", "recipient", "recipients", "channel", "email", "url", "path", "file_path", "title", "name", "id"];
  const target = custom.target ?? stringify(targetKeys.map((k) => i[k]).find((v) => v !== undefined && v !== "")) ?? "";
  const detailKeys = ["subject", "text", "message", "body", "content", "description", "command", "query"];
  const detail = custom.detail ?? stringify(detailKeys.map((k) => i[k]).find((v) => v !== undefined && v !== "")) ?? "";
  return { action, target: clip(target, 200), detail: clip(detail, 600) };
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
function stringify(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ");
  return JSON.stringify(v);
}

/** Copy of a tool input that is safe to keep in an audit log: secrets masked, long text cut. */
/** Secret-looking values inside text: API keys, bearer tokens, key=value credentials. */
const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(sk-ant-[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{8,}/g, "$1[redacted]"],
  [/\b(sk-[A-Za-z0-9]{2})[A-Za-z0-9_-]{18,}/g, "$1[redacted]"],
  [/\b(gh[pousr]_)[A-Za-z0-9]{20,}/g, "$1[redacted]"],
  [/\b(xox[abpr]-)[A-Za-z0-9-]{10,}/g, "$1[redacted]"],
  [/\b(AKIA)[A-Z0-9]{16}\b/g, "$1[redacted]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[redacted]"],
  [/\b((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&'"]+)/gi, "$1[redacted]"],
];

function redactText(s: string) {
  return SECRET_PATTERNS.reduce((t, [re, to]) => t.replace(re, to), s);
}

export function redact(input: unknown, depth = 0): unknown {
  if (depth > 6) return "[…]";
  if (typeof input === "string") {
    const t = redactText(input);
    return t.length > 2000 ? `${t.slice(0, 2000)}… (${t.length - 2000} more chars)` : t;
  }
  if (Array.isArray(input)) return input.slice(0, 50).map((v) => redact(v, depth + 1));
  if (input && typeof input === "object") {
    return Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, /pass(word)?|secret|token|api[_-]?key|authorization|cookie|card|cvv|ssn/i.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  return input;
}
