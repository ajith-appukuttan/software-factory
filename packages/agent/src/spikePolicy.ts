import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { isInside } from "./workspace";

/**
 * Stage 01 only: a minimal guard until the sandbox (Stage 03) and the permission
 * engine (Stage 06) exist. Allows everything except file writes outside the workspace.
 * Bash is NOT contained by this; run the spike in a throwaway VM or dev container.
 */
export function spikePolicy(workspace: string): CanUseTool {
  return async (toolName, input) => {
    if (toolName === "Write" || toolName === "Edit") {
      const p = String(input.file_path ?? "");
      if (!isInside(workspace, p)) {
        return { behavior: "deny", message: `Writing outside the workspace is not allowed: ${p}` };
      }
    }
    return { behavior: "allow", updatedInput: input };
  };
}
