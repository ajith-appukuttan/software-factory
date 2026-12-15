import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const MAX_FILE_BYTES = 400 * 1024 ** 2;

type Text = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): Text => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/**
 * Checks a path the agent wants to deliver. Only regular files under outputs/ qualify;
 * symlinks are resolved first so a link can't smuggle out anything else.
 * Returns the path relative to the workspace, or an error message.
 */
export async function checkDeliverable(workspace: string, p: string): Promise<{ rel: string } | { error: string }> {
  const outputs = await realpath(path.join(workspace, "outputs")).catch(() => null);
  if (!outputs) return { error: "There is no outputs folder." };
  const real = await realpath(path.resolve(workspace, p)).catch(() => null);
  if (!real) return { error: `No such file: ${p}` };
  if (!real.startsWith(`${outputs}${path.sep}`)) return { error: "Only files in the outputs folder can be sent. Save the finished file there first." };
  const st = await stat(real);
  if (!st.isFile()) return { error: `${p} is not a file.` };
  if (st.size > MAX_FILE_BYTES) return { error: `${p} is too large to send (max 400 MB).` };
  return { rel: path.relative(path.dirname(outputs), real).split(path.sep).join("/") };
}

/** The runner's own tools, served to the SDK in-process as mcp__sf__<name>. */
export function runnerTools(opts: { workspace: string; onFileReady: (rel: string, note?: string) => void; extra?: NonNullable<Parameters<typeof createSdkMcpServer>[0]["tools"]> }) {
  return createSdkMcpServer({
    name: "sf",
    version: "0.1.0",
    tools: [
      tool(
        "send_file",
        "Deliver a finished file to the person. It appears in their chat as a file they can preview and download. " +
          "Only files in the outputs folder can be sent; send each deliverable once it's finished. Name files clearly " +
          '(e.g. "Q3 revenue model.xlsx") using letters, digits, spaces, dots, underscores and hyphens.',
        {
          path: z.string().describe("Path of the file, e.g. outputs/report.docx"),
          note: z.string().max(200).optional().describe("One short line about the file, shown with it"),
        },
        async ({ path: p, note }) => {
          const r = await checkDeliverable(opts.workspace, p);
          if ("error" in r) return text(r.error, true);
          opts.onFileReady(r.rel, note);
          return text(`Sent ${path.basename(r.rel)} to the person.`);
        },
      ),
      ...(opts.extra ?? []),
    ],
  });
}
