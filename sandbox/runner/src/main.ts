/**
 * Entry point inside the sandbox container:
 *   node --import tsx /opt/sf/sandbox/runner/src/main.ts
 * stdout is the protocol channel; logs go to stderr.
 */
import { ensureWorkspace } from "@sf/agent";
import { runRunner } from "./runner";

// Anything else that writes to stdout would corrupt the protocol, so route console.log to stderr.
console.log = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(" ")}\n`);

const cwd = process.env.SF_WORKSPACE ?? "/workspace";
// A fresh workspace volume is empty: create uploads/, outputs/ and scratch/.
await ensureWorkspace(cwd);
await runRunner({ input: process.stdin, output: process.stdout, cwd });
process.exit(0);
