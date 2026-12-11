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
    case "AskUserQuestion":
      return { verb: "Asked you a question" };
    case "WebSearch":
    case "web_search":
      return { verb: "Searched the web for", target: typeof i.query === "string" ? i.query : undefined };
    case "WebFetch":
    case "web_fetch":
      return { verb: "Read", target: typeof i.url === "string" ? i.url : undefined };
    default: {
      const mcp = /^mcp__([^_]+)__(.+)$/.exec(name);
      if (mcp) return { verb: `Used ${mcp[1]}`, target: mcp[2]!.replace(/_/g, " ") };
      return { verb: `Used ${name}` };
    }
  }
}

/** True when the target is a shell command or code, shown in a monospace face. */
export const isCodeTarget = (name: string) => name === "Bash" || name === "Grep" || name === "Glob";
