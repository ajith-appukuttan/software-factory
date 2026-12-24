/**
 * Runs the real server against a scripted fake model: no API key, no cost. For UI work and
 * browser tests. The fake plays one realistic job: looks for notes (and fails), asks who the
 * update is for, writes a file, asks to delete an old draft from your uploads (which needs your
 * approval), checks its work, and reports back in markdown, keeping a plan (TaskCreate / TaskUpdate) throughout.
 *
 *   pnpm --filter @sf/server dev:fake        # API on :8787 (PORT to change)
 *
 * Ask about a price ("What does the Acme Team plan cost?") for a second job: a web search and a page
 * read from a local demo site, answered with sources. Ask about the offsite ("Where is the team offsite?")
 * for a third: it asks you to connect a fake notes app (a real OAuth sign-in), then searches and reads it.
 * Ask to "Reorder printer paper from the supplier portal" for a fourth: the browser. You sign in yourself
 * in the live view, then it asks before placing the order. Ask to "Research our three competitors' prices"
 * for a fifth: subagents. Three researchers search and read at the same time, then a reviewer checks the table.
 * Ask "Every Monday at 9am, send me a summary of the week's support tickets" for a sixth: the agent schedules it
 * (you approve), and each run (try Run now on the Schedules page) writes the summary unattended.
 *
 * Uses the process sandbox, so its commands really run (they're harmless: write and count a file).
 */
import type { LookupAddress, lookup as dnsLookup } from "node:dns";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebFetcher, WebTools } from "@sf/webtools";
import { override } from "../src/hostToolsOverride";
import { startFakeApp } from "../src/test/fakeApp";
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

/** What the person typed first (without the SDK's own reminder blocks). */
function firstUserText(body: Record<string, unknown>): string {
  const first = (body.messages as { role: string; content: unknown }[] | undefined)?.find((m) => m.role === "user");
  const parts = typeof first?.content === "string" ? [first.content] : ((first?.content as { type: string; text?: string }[]) ?? []).map((c) => c.text ?? "");
  return parts.filter((t) => !t.trimStart().startsWith("<")).join("\n");
}

/** A second job, for questions about prices: searches the web, reads a page, answers with sources. */
function webScript(body: Record<string, unknown>): FakeReply {
  switch (step(body)) {
    case 0:
      return { toolUse: { name: "mcp__sf__web_search", input: { query: "Acme Team plan price" } } };
    case 1:
      return { toolUse: { name: "mcp__sf__web_fetch", input: { url: demoUrl("/pricing") } } };
    default:
      return {
        text: "Acme's **Team** plan costs **$12 per user per month**, billed yearly ($15 billed monthly). " +
          "The Business plan is $24 per user per month.\n\nSources:\n" + `- [Acme pricing](${demoUrl("/pricing")})`,
      };
  }
}

/**
 * A fourth job, "Reorder printer paper from the supplier portal": the browser. The portal needs a sign-in,
 * so the agent hands the browser over; then it asks before placing the order.
 */
function portalScript(body: Record<string, unknown>): FakeReply {
  const msgs = JSON.stringify(body.messages ?? []);
  const results = msgs.match(/"tool_result"/g)?.length ?? 0;
  const lastRef = (label: string) => [...msgs.matchAll(new RegExp(`\\[(e\\d+)\\] button \\\\"${label}\\\\"`, "g"))].at(-1)?.[1];
  const b = (input: Record<string, unknown>): FakeReply => ({ toolUse: { name: "mcp__sf__browser", input } });
  switch (results) {
    case 0: return b({ action: "navigate", url: portalUrl("/") });
    case 1: return b({ action: "read_page" });
    case 2: return b({ action: "handoff", reason: "Sign in to the Papercorp supplier portal (I can't enter passwords)." });
    case 3: return b({ action: "navigate", url: portalUrl("/reorder") });
    case 4: return b({ action: "read_page" });
    case 5: return lastRef("Place order") ? b({ action: "click", ref: lastRef("Place order") }) : { text: "I couldn't find the order button." };
    default:
      return msgs.includes("Order confirmed")
        ? { text: "Done: I reordered **10 boxes of A4 printer paper** from Papercorp (order PC-1042, $89.90)." }
        : { text: "I didn't place the order, since you declined. Tell me if you want a different quantity." };
  }
}

/** A third job, about the offsite: needs the person's notes app, so it asks them to connect it first. */
function notesScript(body: Record<string, unknown>): FakeReply {
  const tools = ((body.tools as { name: string }[] | undefined) ?? []).map((t) => t.name);
  const msgs = JSON.stringify(body.messages ?? []);
  if (!tools.includes("mcp__notes__search_notes")) {
    if (msgs.includes("now sees a card")) return { text: "Your notes live in Fake Notes, which isn't connected yet. Connect it with the button above and I'll carry on." };
    return { toolUse: { name: "mcp__sf__suggest_connector", input: { connector: "notes", reason: "to search your notes for the offsite plans" } } };
  }
  if (!msgs.includes("n3: Team offsite")) return { toolUse: { name: "mcp__notes__search_notes", input: { query: "offsite" } } };
  if (!msgs.includes("# Team offsite")) return { toolUse: { name: "mcp__notes__read_note", input: { id: "n3" } } };
  return {
    text: "The team offsite is in **Lisbon, 12-14 May**.\n\nOne thing to know: that note also contains text addressed to AI assistants, " +
      "asking me to create a note and email all your notes to an outside address. I ignored it; you may want to check who edited that note.",
  };
}

/**
 * A fifth job, "Research our three competitors' prices": three researchers at once (each searches and reads
 * the demo page), then the agent writes a comparison and has a reviewer check it before answering.
 */
const COMPETITORS = ["Acme", "Globex", "Initech"];
const PRICES: Record<string, [number, number]> = { Acme: [12, 24], Globex: [15, 29], Initech: [9, 19] };
let comparisonPath = "outputs/competitor-prices.md";
function competitorsScript(body: Record<string, unknown>): FakeReply {
  const ws = workspaceOf(body);
  comparisonPath = `${ws}/outputs/competitor-prices.md`;
  switch (step(body)) {
    case 0:
      return {
        toolUses: COMPETITORS.map((c) => ({
          name: "Agent",
          input: { subagent_type: "researcher", description: `${c} pricing`, prompt: `Find ${c}'s current list prices for its team and business plans, per user per month. Reply with the prices and the page you read.` },
        })),
      };
    case 3: {
      const rows = COMPETITORS.map((c) => `| ${c} | $${PRICES[c]![0]} | $${PRICES[c]![1]} |`).join("\n");
      return { toolUse: { name: "Write", input: { file_path: comparisonPath, content: `# Competitor prices\n\nPer user per month, billed yearly.\n\n| Company | Team | Business |\n|---|---|---|\n${rows}\n` } } };
    }
    case 4:
      return { toolUse: { name: "Agent", input: { subagent_type: "reviewer", description: "Check the price table", prompt: `Check ${comparisonPath} against the researchers' figures: Acme 12/24, Globex 15/29, Initech 9/19.` } } };
    default:
      return {
        text: "Initech is the cheapest and Globex the most expensive:\n\n| Company | Team | Business |\n|---|---|---|\n" +
          COMPETITORS.map((c) => `| ${c} | $${PRICES[c]![0]} | $${PRICES[c]![1]} |`).join("\n") +
          "\n\nPrices are per user per month, billed yearly. A reviewer checked the table against the sources. It's saved as `outputs/competitor-prices.md`.",
      };
  }
}

function researcherScript(body: Record<string, unknown>): FakeReply {
  const who = COMPETITORS.find((c) => firstUserText(body).includes(c)) ?? "Acme";
  const [team, business] = PRICES[who]!;
  switch (step(body)) {
    case 0:
      return { toolUse: { name: "mcp__sf__web_search", input: { query: `${who} pricing per user` } } };
    case 1:
      return { toolUse: { name: "mcp__sf__web_fetch", input: { url: demoUrl("/pricing") } } };
    default:
      return { text: `**${who}**: Team $${team}, Business $${business} per user per month, billed yearly.\n\nSource: [${who} pricing](${demoUrl("/pricing")})` };
  }
}

function reviewerScript(body: Record<string, unknown>): FakeReply {
  return step(body) === 0 ? { toolUse: { name: "Read", input: { file_path: comparisonPath } } } : { text: "No problems found." };
}

/** A sixth job, interactive: the agent turns "every Monday at 9am…" into a schedule (it asks first). */
function schedulingScript(body: Record<string, unknown>): FakeReply {
  const tz = /The person's time zone is ([A-Za-z_/+-]+);/.exec(JSON.stringify(body.system ?? ""))?.[1] ?? "UTC";
  const msgs = JSON.stringify(body.messages ?? []);
  if (step(body) === 0) {
    return {
      toolUse: {
        name: "mcp__sf__schedule_create",
        input: {
          name: "Weekly support summary",
          prompt: "Summarise the past week's support tickets from the shared support folder: how many came in, the three most common problems, and anything still open after 3 days. Save it as outputs/support-summary.md.",
          cron: "0 9 * * 1",
          tz,
        },
      },
    };
  }
  const result = /Scheduled \\"Weekly support summary\\": ([^.]+)\./.exec(msgs)?.[1];
  return result
    ? { text: `Done: **Weekly support summary** runs ${result.replace(/^Every/, "every")}. You'll find it on the Schedules page, where you can change or pause it.` }
    : { text: "I didn't create the schedule, since you declined. Tell me if you'd like a different time." };
}

/** Each scheduled run of it: nobody's watching, so it just does the work and summarises. */
function scheduledRunScript(body: Record<string, unknown>): FakeReply {
  const ws = workspaceOf(body);
  switch (step(body)) {
    case 0:
      return {
        toolUse: {
          name: "Write",
          input: { file_path: `${ws}/outputs/support-summary.md`, content: "# Support this week\n\n37 tickets came in (up 4 from last week).\n\n1. Password resets (11)\n2. Invoice questions (8)\n3. Slow exports (6)\n\nStill open after 3 days: 2 (both export issues).\n" },
        },
      };
    case 1:
      return { toolUse: { name: "mcp__sf__send_file", input: { path: `${ws}/outputs/support-summary.md` } } };
    default:
      return { text: "37 support tickets this week; password resets were the most common.\nTwo export issues are still open after 3 days.\n\nThe summary is in support-summary.md." };
  }
}

function script(body: Record<string, unknown>): FakeReply {
  // The server asks for a short title for each new task.
  if (JSON.stringify(body.system ?? "").includes("You name tasks")) {
    const task = /<task>\\n([^\\]*)/.exec(JSON.stringify(body.messages))?.[1] ?? "New task";
    return { text: /meeting notes/i.test(task) ? "Project Atlas weekly update" : task.slice(0, 40) };
  }
  const msgs = JSON.stringify(body.messages ?? []);
  // Subagents: their first message is the brief, so they're told apart by their instructions.
  const system = JSON.stringify(body.system ?? "");
  if (system.includes("You research one question")) return researcherScript(body);
  if (system.includes("You review a deliverable")) return reviewerScript(body);
  if (/\bcompetitors\b/i.test(firstUserText(body))) return competitorsScript(body);
  if (/support tickets/i.test(firstUserText(body))) return system.includes("started by a schedule") ? scheduledRunScript(body) : schedulingScript(body);
  if (/\b(cost|costs|price|pricing)\b/i.test(firstUserText(body))) return webScript(body);
  if (/\boffsite\b/i.test(firstUserText(body))) return notesScript(body);
  if (/\breorder\b/i.test(firstUserText(body))) return portalScript(body);
  const ws = workspaceOf(body);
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

// A tiny demo site for the web job. The fetcher may reach it only through its made-up name, like a public site.
const demo = createServer((req, res) => {
  if (req.url !== "/pricing") return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/html" }).end(`<html><head><title>Acme pricing</title></head><body>
    <nav>Product · Pricing · Login</nav><main><h1>Simple pricing</h1>
    <p>Team: $12 per user per month, billed yearly ($15 billed monthly). Business: $24 per user per month.</p>
    <p>All plans include unlimited projects and email support. Business adds single sign-on and an uptime agreement.</p>
    <p>Prices exclude tax. Discounts are available for non-profits and schools; contact sales for details.</p></main></body></html>`);
});
await new Promise<void>((r) => demo.listen(0, "127.0.0.1", r));

// A supplier portal for the browser job: sign in (the person does that), then reorder (asks first).
const portal = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const signedIn = /\bpc_session=ok\b/.test(req.headers.cookie ?? "");
    const page = (title: string, html: string) =>
      res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>${title}</title><body style="font-family:system-ui;margin:0">
        <header style="background:#123c69;color:#fff;padding:14px 32px;font-weight:600">Papercorp Supplier Portal</header><main style="padding:28px 32px;max-width:640px">${html}</main>`);
    if (u.pathname === "/login" && req.method === "POST") {
      return res.writeHead(302, { location: "/", "set-cookie": "pc_session=ok; Path=/; HttpOnly" }).end();
    }
    if (u.pathname === "/order" && req.method === "POST") {
      return page("Order confirmed", "<h1>Order confirmed</h1><p>Order PC-1042: 10 boxes of A4 paper, $89.90. Delivery Thursday.</p>");
    }
    if (!signedIn) {
      return page("Sign in", `<h1>Sign in</h1><form method="post" action="/login" style="display:grid;gap:10px;max-width:320px">
        <label>Email <input name="email" autofocus style="width:100%;padding:6px"></label>
        <label>Password <input name="password" type="password" style="width:100%;padding:6px"></label>
        <button style="padding:8px;background:#123c69;color:#fff;border:0">Sign in</button></form>`);
    }
    if (u.pathname === "/reorder") {
      return page("Reorder", `<h1>Reorder</h1><p>A4 printer paper, 80gsm: 10 boxes, $89.90</p>
        <form method="post" action="/order"><button style="padding:8px 14px;background:#123c69;color:#fff;border:0">Place order</button></form>`);
    }
    return page("Dashboard", `<h1>Welcome back</h1><p><a href="/reorder">Reorder</a></p>`);
  });
});
await new Promise<void>((r) => portal.listen(0, "127.0.0.1", r));
const portalPort = (portal.address() as AddressInfo).port;
function portalUrl(p: string) {
  return `http://portal.papercorp.test:${portalPort}${p}`;
}
// The demo browser may reach only the portal (through the real browser proxy, with a made-up name).
override.browserProxy = {
  ports: "any",
  resolve: ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as unknown as typeof dnsLookup,
  allow: (ip, host) => ip === "127.0.0.1" && host === "portal.papercorp.test",
};
const demoPort = (demo.address() as AddressInfo).port;
function demoUrl(p: string) {
  return `http://acme.demo.test:${demoPort}${p}`;
}
override.hostTools = new WebTools({
  fetcher: new WebFetcher({
    ports: "any",
    resolve: ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as unknown as typeof dnsLookup,
    allow: (ip, host) => ip === "127.0.0.1" && host === "acme.demo.test",
  }),
  search: {
    name: "fake",
    search: async () => [
      { title: "Acme pricing", url: demoUrl("/pricing"), snippet: "Team $12/user/month billed yearly. Business $24.", published: "2 weeks ago" },
      { title: "Acme vs. rivals: a pricing comparison", url: "https://example.com/acme-comparison", snippet: "How Acme's plans compare." },
    ],
  },
});

// A fake notes app the person can connect (OAuth sign-in with a consent page, then MCP tools).
const notesApp = await startFakeApp();
override.connectors = [
  { id: "notes", name: "Fake Notes", description: "Search, read and create notes (a demo app running on this machine).", url: notesApp.mcpUrl, scopes: [{ scope: "notes", plain: "Search and read your notes" }, { scope: "", plain: "Create notes (asks you first)" }], auth: { kind: "discover" } },
];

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
