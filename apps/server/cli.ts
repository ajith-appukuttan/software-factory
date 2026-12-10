/**
 * Stage 01 spike: run the agent from the terminal.
 *
 *   pnpm --filter @sf/server cli "Analyse uploads/sales.csv and save a chart to outputs/chart.png"
 *
 * WARNING: until Stage 03 adds the sandbox, Bash runs on this machine.
 * Use a throwaway VM or dev container.
 */
import path from "node:path";
import { runAgent } from "./src/agent/runtime";
import { spikePolicy } from "./src/agent/spikePolicy";
import { ensureWorkspace } from "./src/agent/workspace";

const prompt = process.argv.slice(2).join(" ").trim();
if (!prompt) {
  console.error('usage: pnpm --filter @sf/server cli "<task>"');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const ws = await ensureWorkspace(process.env.SPIKE_WORKSPACE ?? path.resolve(import.meta.dirname, "../../tmp/workspace"));
console.log(`\x1b[2mworkspace: ${ws}\x1b[0m`);

const c = { dim: "\x1b[2m", cyan: "\x1b[36m", green: "\x1b[32m", red: "\x1b[31m", reset: "\x1b[0m" };
const short = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());

let exitCode = 0;
for await (const ev of runAgent({ prompt, cwd: ws, canUseTool: spikePolicy(ws), signal: ac.signal })) {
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
process.exit(exitCode);
