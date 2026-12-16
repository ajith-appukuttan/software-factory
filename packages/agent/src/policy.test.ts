import { describe, expect, it } from "vitest";
import { Policy, hardFloor, redact, type Rule } from "./policy";

const ws = "/workspace";
const p = new Policy();
const tier = (tool: string, input: Record<string, unknown> = {}) => p.evaluate({ tool, input, workspace: ws }).tier;

describe("default policy", () => {
  it("lets the agent read, search and work inside its workspace", () => {
    expect(tier("Read", { file_path: "/etc/hosts" })).toBe("auto");
    expect(tier("Grep", { pattern: "x" })).toBe("auto");
    expect(tier("Write", { file_path: "/workspace/outputs/report.md" })).toBe("auto");
    expect(tier("Edit", { file_path: "scratch/notes.md" })).toBe("auto");
    expect(tier("Bash", { command: "python3 analyse.py > outputs/result.csv" })).toBe("auto");
  });

  it("refuses writes outside the workspace", () => {
    expect(tier("Write", { file_path: "/etc/passwd" })).toBe("never");
    expect(tier("Write", { file_path: "/workspace/../etc/passwd" })).toBe("never");
    expect(tier("Edit", { file_path: "/workspacex/a" })).toBe("never");
    const r = p.evaluate({ tool: "Write", input: { file_path: "/etc/x" }, workspace: ws });
    expect(r.tier === "never" && r.message).toMatch(/Ask the person/);
  });

  it("asks before deleting or overwriting the person's uploads", () => {
    expect(tier("Bash", { command: "rm -rf uploads" })).toBe("ask");
    expect(tier("Bash", { command: "rm /workspace/uploads/data.csv" })).toBe("ask");
    expect(tier("Bash", { command: "mv uploads/a.csv scratch/" })).toBe("ask");
    expect(tier("Bash", { command: "echo x > uploads/a.csv" })).toBe("ask");
    expect(tier("Bash", { command: "cat uploads/a.csv | wc -l" })).toBe("auto");
    expect(tier("Write", { file_path: "/workspace/uploads/a.csv" })).toBe("ask");
    expect(tier("Edit", { file_path: "uploads/a.csv" })).toBe("ask");
    expect(tier("Edit", { file_path: "scratch/uploads-notes.md" })).toBe("auto");
  });

  it("asks for anything it doesn't know", () => {
    expect(tier("SomethingNew")).toBe("ask");
    expect(tier("mcp__gmail__send_email", { to: "dana@acme.com" })).toBe("ask");
  });

  it("lets the person's apps be read without asking", () => {
    expect(tier("mcp__gmail__search_threads")).toBe("auto");
    expect(tier("mcp__google_drive__get_file")).toBe("auto");
  });

  it("never lets the agent type passwords or card numbers", () => {
    expect(tier("mcp__sf__browser", { action: "enter_password" })).toBe("never");
    expect(tier("mcp__sf__browser", { action: "submit" })).toBe("ask");
    expect(tier("mcp__sf__browser", { action: "navigate" })).toBe("auto");
  });
});

describe("hard floor", () => {
  it("overrides a rule that would let an external side effect run", () => {
    const loose: Rule[] = [{ tool: /.*/, tier: "auto" }];
    const lp = new Policy(loose);
    for (const tool of ["mcp__gmail__send_email", "mcp__slack__post_message", "mcp__stripe__create_payment", "mcp__drive__delete_file", "mcp__calendar__create_event"]) {
      expect(lp.evaluate({ tool, input: {}, workspace: ws }).tier).toBe("ask");
    }
    expect(lp.evaluate({ tool: "mcp__gmail__search_threads", input: {}, workspace: ws }).tier).toBe("auto");
    expect(lp.evaluate({ tool: "Bash", input: {}, workspace: ws }).tier).toBe("auto");
  });
  it("connected apps: tools marked read-only run; writes ask; a send stays a send whatever the app claims", () => {
    const p = new Policy();
    const t = (tool: string, readOnly?: boolean) => p.evaluate({ tool, input: {}, workspace: ws, readOnly }).tier;
    expect(t("mcp__notion__notion-search", true)).toBe("auto");
    expect(t("mcp__notion__notion-search")).toBe("auto"); // a verb after the app's own prefix
    expect(t("mcp__gmail__gmail_list_labels")).toBe("auto");
    expect(t("mcp__notion__notion-create-pages", false)).toBe("ask");
    expect(t("mcp__notion__notion-create-pages", true)).toBe("ask"); // hyphenated side effect, hint ignored
    expect(t("mcp__notes__send_note-by-email", true)).toBe("ask");
    expect(t("mcp__gmail__gmail_send_message", true)).toBe("ask");
    expect(t("mcp__notes__mystery_tool")).toBe("ask"); // unknown and not marked read-only
    expect(t("mcp__sf__suggest_connector")).toBe("auto");
  });
  it("never loosens never or ask", () => {
    expect(hardFloor("mcp__x__send", "never")).toBe("never");
    expect(hardFloor("Bash", "ask")).toBe("ask");
  });
});

describe("approval card text", () => {
  it("describes app actions in plain words", () => {
    const r = p.evaluate({ tool: "mcp__gmail__send_email", input: { to: "dana@acme.com", subject: "Q3 numbers" }, workspace: ws });
    expect(r).toMatchObject({ tier: "ask", action: "Send email in Gmail", target: "dana@acme.com", detail: "Q3 numbers" });
  });
  it("uses a rule's own description", () => {
    const r = p.evaluate({ tool: "Bash", input: { command: "rm uploads/old.csv" }, workspace: ws });
    expect(r).toMatchObject({ action: "Delete or overwrite your uploaded files", target: "", detail: "rm uploads/old.csv" });
  });
  it("cuts very long text", () => {
    const r = p.evaluate({ tool: "Mystery", input: { text: "x".repeat(2000) }, workspace: ws });
    expect(r.tier === "ask" && r.detail.length).toBe(600);
  });
});

describe("redact", () => {
  it("masks secrets at any depth and cuts long strings", () => {
    expect(redact({ to: "a", auth: { api_key: "sk-1", password: "p" }, body: "y".repeat(3000) })).toEqual({
      to: "a",
      auth: { api_key: "[redacted]", password: "[redacted]" },
      body: expect.stringMatching(/^y{2000}… \(1000 more chars\)$/),
    });
  });

  it("masks secret-looking values inside text, and leaves ordinary text alone", () => {
    const masked = redact({
      command: [
        "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' https://api.example.com",
        "export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
        "git clone https://ghp_abcdefghijklmnopqrstuvwxyz0123@github.com/x/y",
        "aws s3 ls # AKIAABCDEFGHIJKLMNOP",
        "mysql --password=hunter2 -u root",
      ].join("\n"),
    }) as { command: string };
    for (const secret of ["abcdefghijklmnopqrstuvwxyz0123", "api03-abcdefghijklmnop", "ABCDEFGHIJKLMNOP", "hunter2"]) expect(masked.command).not.toContain(secret);
    expect(masked.command).toContain("https://api.example.com");
    expect(masked.command).toContain("mysql --password=[redacted] -u root");
    expect(redact("Write the Q3 sales summary to outputs/summary.md")).toBe("Write the Q3 sales summary to outputs/summary.md");
  });
});

describe("isInside (workspace helper)", async () => {
  const { isInside } = await import("./workspace");
  it("accepts paths in the workspace and rejects escapes", () => {
    expect(isInside("/ws", "/ws/outputs/a.txt")).toBe(true);
    expect(isInside("/ws", "outputs/a.txt")).toBe(true);
    expect(isInside("/ws", "/ws/../etc/passwd")).toBe(false);
    expect(isInside("/ws", "/wsx/a")).toBe(false);
  });
});
