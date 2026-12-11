/**
 * Run the agent from the terminal.
 *
 *   pnpm --filter @sf/server cli "Analyse uploads/sales.csv and chart it"
 *   pnpm --filter @sf/server cli --sandbox --uploads ./data "…"   # through the sandbox stack
 *
 * Without --sandbox (Stage 01 spike), the agent runs in this process and its shell commands run
 * on this machine. With --sandbox, it runs through the relay and a sandbox driver
 * (SANDBOX_DRIVER=process|docker, see src/sandbox/stack.ts); outputs are copied to ./tmp/cli-outputs/.
 */
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { ensureWorkspace, Policy, runAgent, type CanUseTool } from "@sf/agent";
import type { AgentEvent } from "@sf/shared";
import { createSandboxStack } from "./src/sandbox";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { sandbox: { type: "boolean", default: false }, uploads: { type: "string" } },
});
const prompt = positionals.join(" ").trim();
if (!prompt) {
  console.error('usage: pnpm --filter @sf/server cli [--sandbox] [--uploads <dir>] "<task>"');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY && process.env.SANDBOX_DRIVER !== "docker") {
  console.error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const c = { dim: "\x1b[2m", cyan: "\x1b[36m", green: "\x1b[32m", red: "\x1b[31m", reset: "\x1b[0m" };
const short = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);
let exitCode = 0;

function print(ev: AgentEvent) {
  switch (ev.type) {
    case "assistant_text":
      console.log(ev.delta);
      break;
    case "tool_call":
      console.log(`${c.cyan}→ ${ev.name}${c.reset} ${c.dim}${short(JSON.stringify(ev.input))}${c.reset}`);
      break;
    case "tool_result":
      console.log(`${ev.ok ? `${c.green}✓` : `${c.red}✗`}${c.reset} ${c.dim}${short(ev.summary.replace(/\s+/g, " "))}${c.reset}`);
      break;
    case "usage":
      console.log(`${c.dim}tokens in ${ev.inputTokens}, out ${ev.outputTokens}${ev.costUsd != null ? `, $${ev.costUsd.toFixed(4)}` : ""}${c.reset}`);
      break;
    case "status":
      if (ev.state === "error") exitCode = 1;
      console.log(`[${ev.state}]${ev.error ? ` ${ev.error}` : ""}`);
      break;
  }
}

const repoRoot = path.resolve(import.meta.dirname, "../..");
const policy = new Policy();

/** The real policy; an "ask" becomes a y/N prompt in the terminal. */
async function decide(tool: string, input: Record<string, unknown>, workspace: string): Promise<{ allow: boolean; message?: string }> {
  const r = policy.evaluate({ tool, input, workspace });
  if (r.tier === "auto") return { allow: true };
  if (r.tier === "never") {
    console.log(`${c.red}✗ refused:${c.reset} ${tool} ${c.dim}${short(JSON.stringify(input))}${c.reset}`);
    return { allow: false, message: r.message };
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\n${c.cyan}? ${r.action}${c.reset}${r.target ? ` ${r.target}` : ""}${r.detail ? `\n  ${c.dim}${r.detail}${c.reset}` : ""}\n  Allow? [y/N] `);
  rl.close();
  const allow = /^y(es)?$/i.test(answer.trim());
  return allow ? { allow } : { allow, message: "Declined by the person. Don't retry it; ask them what they'd like instead." };
}

const canUseTool = (workspace: string): CanUseTool => async (tool, input) => {
  const d = await decide(tool, input, workspace);
  return d.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: d.message! };
};

if (!values.sandbox) {
  const ws = await ensureWorkspace(process.env.SPIKE_WORKSPACE ?? path.join(repoRoot, "tmp/workspace"));
  console.log(`${c.dim}workspace: ${ws} (not sandboxed)${c.reset}`);
  const ac = new AbortController();
  process.on("SIGINT", () => ac.abort());
  for await (const ev of runAgent({ prompt, cwd: ws, canUseTool: canUseTool(ws), signal: ac.signal })) print(ev);
  process.exit(exitCode);
}

// --sandbox: the same path the API server will use.
const stack = await createSandboxStack(process.env, { log: (m) => console.error(`${c.dim}${m}${c.reset}`) });
const sessionId = `cli-${Date.now().toString(36)}`;
const sb = await stack.manager.get(sessionId);
if (values.uploads) await sb.putFiles(path.resolve(values.uploads), "uploads");
process.on("SIGINT", () => sb.conn.send({ t: "stop" }));

sb.conn.send({ t: "start", prompt, config: { model: process.env.MODEL_MAIN || undefined } });
for await (const m of sb.conn.messages()) {
  if (m.t === "event") print(m.event);
  if (m.t === "permission_request") {
    const d = await decide(m.tool, m.input, sb.workspacePath);
    sb.conn.send({ t: "permission_result", reqId: m.reqId, allow: d.allow, message: d.message });
  }
  if (m.t === "exit") {
    if (m.reason === "error") exitCode = 1;
    break;
  }
}
const out = path.join(repoRoot, "tmp/cli-outputs", sessionId);
await sb.getFiles("outputs", out);
console.log(`${c.dim}outputs copied to ${out}${c.reset}`);
await stack.manager.destroy(sessionId);
await stack.close();
process.exit(exitCode);
