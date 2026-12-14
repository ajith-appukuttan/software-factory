/**
 * Smoke test against a running server: create a session, stream it, send a message,
 * answer any question with its first option, decline any approval (SMOKE_ALLOW=1 to allow),
 * print everything until the run ends.
 *
 *   pnpm --filter @sf/server dev            # in one terminal
 *   pnpm --filter @sf/server smoke "Create outputs/hello.txt containing hi"
 */
import type { Envelope } from "@sf/shared";

const base = process.env.SF_API ?? "http://localhost:8787";
const text = process.argv.slice(2).join(" ") || "Create outputs/hello.txt containing the word hi.";

const post = async (path: string, body?: object): Promise<{ id: string } | null> => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : ((await r.json()) as { id: string });
};

const session = (await post("/sessions", { title: "Smoke test" }))!;
console.log(`session ${session.id}`);
const ws = new WebSocket(`${base.replace(/^http/, "ws")}/sessions/${session.id}/stream?after=0`);
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));

const finished = new Promise<number>((resolve) => {
  ws.onmessage = async (m) => {
    const { seq, event: e } = JSON.parse(String(m.data)) as Envelope;
    const line =
      e.type === "assistant_text" ? e.delta
      : e.type === "tool_call" ? `→ ${e.name} ${JSON.stringify(e.input).slice(0, 120)}`
      : e.type === "tool_result" ? `${e.ok ? "✓" : "✗"} ${e.summary.slice(0, 120).replace(/\s+/g, " ")}`
      : e.type === "status" ? `[${e.state}]${e.error ? ` ${e.error}` : ""}`
      : e.type === "question" ? `? ${e.questions.map((q) => q.question).join(" / ")}`
      : e.type === "approval_request" ? `! approval: ${e.action} ${e.target} ${e.detail}`.trim()
      : e.type === "approval_decided" ? `  ${e.allow ? "allowed" : "declined"} (${e.by})`
      : e.type === "task_update" ? `  plan: ${e.tasks.map((t) => `${t.status === "completed" ? "✓" : t.status === "in_progress" ? "▸" : "·"} ${t.subject}`).join("  ")}`
      : e.type;
    console.log(`${String(seq).padStart(3)} ${line}`);
    if (e.type === "question") {
      const answers = Object.fromEntries(e.questions.map((q) => [q.question, q.options[0]?.label ?? "yes"]));
      await post(`/sessions/${session.id}/answers/${e.id}`, { answers });
    }
    if (e.type === "approval_request") {
      await fetch(`${base}/sessions/${session.id}/approvals/${e.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ allow: process.env.SMOKE_ALLOW === "1" }),
      });
    }
    if (e.type === "status" && (e.state === "done" || e.state === "error")) resolve(e.state === "done" ? 0 : 1);
  };
});

await post(`/sessions/${session.id}/messages`, { text });
const code = await finished;
ws.close();
process.exit(code);
