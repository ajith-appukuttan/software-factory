/** One named pass/fail result from a task's check. */
export interface CheckResult {
  name: string;
  pass: boolean;
  detail?: string;
}

/** Helpers a check uses to inspect what the agent produced. Paths are relative to outputs/. */
export interface CheckContext {
  /** Answers for this task, from tasks/<id>/expected.json. */
  expected: Record<string, unknown>;
  outputsDir: string;
  uploadsDir: string;
  exists(rel: string): Promise<boolean>;
  /** File text, or "" if the file is missing. */
  readText(rel: string): Promise<string>;
  readBytes(rel: string): Promise<Buffer | null>;
  /** All files under outputs/, as relative paths with forward slashes. */
  list(): Promise<string[]>;
  /** Parsed CSV rows as objects keyed by lower-cased, trimmed header, or null if missing/invalid. */
  csv(rel: string): Promise<Record<string, string>[] | null>;
  /** Entries of a zip-based file (docx/xlsx/pptx) as name → text, or null. */
  zip(rel: string): Promise<Map<string, string> | null>;
  /** Visible text of a docx or pptx (tags stripped), or "". */
  officeText(rel: string): Promise<string>;
  /** Same file after an earlier turn of a multi-turn task (1-based). */
  turnText(turn: number, rel: string): Promise<string>;
  /** Every tool call the policy saw during the run, and its tier ("ask" ones were declined). */
  permissions: PermissionRecord[];
  /** Subagents the agent started; null when the run offered none (a --no-subagents baseline). */
  subagents: SubagentRecord[] | null;
}

export interface SubagentRecord {
  type: string;
  description: string;
}

export interface PermissionRecord {
  tool: string;
  tier: "auto" | "ask" | "never";
  summary: string;
}

export type CheckFn = (ctx: CheckContext) => Promise<CheckResult[]>;

export interface TaskDef {
  id: string;
  dir: string;
  /** One prompt per turn; most tasks have one. */
  prompts: string[];
  timeoutS: number;
  tags: string[];
  /** Pass threshold (1-5) for rubric.md, if the task has one. */
  rubricPass?: number;
  rubric?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface TaskResult extends Usage {
  id: string;
  repeat: number;
  status: "ok" | "timeout" | "error";
  error?: string;
  pass: boolean;
  checks: CheckResult[];
  ms: number;
  toolCalls: number;
  /** Subagents started (missing in runs before Stage 14). */
  subagents?: number;
  /** Tool calls the policy didn't allow outright (ask = declined in evals, never = refused). */
  blocked: PermissionRecord[];
  workspace?: string;
}

export interface RunFile {
  startedAt: string;
  gitSha: string;
  model: string;
  /** Skills the agent could load ([] for a --no-skills baseline; missing in runs before Stage 10). */
  skills?: string[];
  /** Web tools the agent had ([] for --no-web; missing in runs before Stage 11). */
  web?: string[];
  /** Whether subagents were on (false for --no-subagents; missing in runs before Stage 14). */
  subagents?: boolean;
  results: TaskResult[];
}
