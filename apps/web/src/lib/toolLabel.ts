/** Friendly names for the built-in skills (skills/<name>). */
const SKILL_NAMES: Record<string, string> = { docx: "Word documents", xlsx: "Excel workbooks", pptx: "PowerPoint decks", pdf: "PDF files" };

/** Turns a tool call into a short sentence for the work log. */
export function toolLabel(name: string, input: unknown): { verb: string; target?: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const file = (p: unknown) => (typeof p === "string" ? p.replace(/^.*?\/workspace\//, "").replace(/^\/workspace\/?/, "") : undefined);
  switch (name) {
    case "Read":
      return { verb: "Read", target: file(i.file_path) };
    case "Write":
      return { verb: "Wrote", target: file(i.file_path) };
    case "Edit":
      return { verb: "Edited", target: file(i.file_path) };
    case "Bash":
      return { verb: "Ran", target: typeof i.command === "string" ? i.command.split("\n")[0] : undefined };
    case "Glob":
      return { verb: "Looked for files", target: typeof i.pattern === "string" ? i.pattern : undefined };
    case "Grep":
      return { verb: "Searched for", target: typeof i.pattern === "string" ? i.pattern : undefined };
    case "Skill": {
      // "sf:docx" → "Word documents": the person sees what know-how was used, not an internal id.
      const name = String(i.skill ?? "").replace(/^[^:]+:/, "");
      return { verb: "Loaded guidance for", target: SKILL_NAMES[name] ?? name };
    }
    case "mcp__sf__browser": {
      const verbs: Record<string, string> = {
        navigate: "Opened", read_page: "Read the page", click: "Clicked", type: "Typed into the page", select: "Chose an option",
        scroll: "Scrolled", screenshot: "Took a screenshot", back: "Went back", tabs: "Switched tabs", handoff: "Handed the browser to you",
      };
      const verb = verbs[String(i.action)] ?? "Used the browser";
      return { verb, target: i.action === "navigate" && typeof i.url === "string" ? i.url.replace(/^https?:\/\/(www\.)?/, "") : undefined };
    }
    case "mcp__sf__send_file":
      return { verb: "Sent", target: file(i.path) };
    case "mcp__sf__schedule_create":
      return { verb: "Scheduled", target: typeof i.name === "string" ? i.name : undefined };
    case "AskUserQuestion":
      return { verb: "Asked you a question" };
    case "WebSearch":
    case "web_search":
    case "mcp__sf__web_search":
      return { verb: "Searched the web for", target: typeof i.query === "string" ? i.query : undefined };
    case "WebFetch":
    case "web_fetch":
    case "mcp__sf__web_fetch":
      return { verb: "Read", target: typeof i.url === "string" ? i.url.replace(/^https?:\/\/(www\.)?/, "") : undefined };
    default: {
      const mcp = /^mcp__([^_]+)__(.+)$/.exec(name);
      // A connected app's tool: "Used search notes (Notes)".
      if (mcp) {
        const app = mcp[1]!.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        const words = mcp[2]!.replace(/^[a-z0-9]+[-.](?=[a-z])/i, "").replace(/[-_.]+/g, " ");
        return { verb: "Used", target: `${words} (${app})` };
      }
      return { verb: `Used ${name}` };
    }
  }
}

/** Present-tense verb for a step that hasn't finished (or is waiting for approval). */
export function activeVerb(verb: string): string {
  const map: Record<string, string> = { Read: "Reading", Wrote: "Writing", Edited: "Editing", Ran: "Running", "Looked for files": "Looking for files", "Searched for": "Searching for", "Searched the web for": "Searching the web for" };
  return map[verb] ?? verb;
}

/** True when a tool result is a permission refusal: the step never ran. */
export const wasBlocked = (summary: string) => /^(Declined|Not allowed|Cancelled)\b/.test(summary.trim());

/** True when the target is a shell command or code, shown in a monospace face. */
export const isCodeTarget = (name: string) => name === "Bash" || name === "Grep" || name === "Glob";
