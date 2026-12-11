export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

type ApiUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

function add(u: Usage, a: ApiUsage | undefined, mode: "all" | "output") {
  if (!a) return;
  if (mode === "all") {
    u.inputTokens += a.input_tokens ?? 0;
    u.cacheReadTokens += a.cache_read_input_tokens ?? 0;
    u.cacheWriteTokens += a.cache_creation_input_tokens ?? 0;
  }
  u.outputTokens += a.output_tokens ?? 0;
}

/** Usage from a non-streaming Messages API JSON response. */
export function usageFromJson(body: string): Usage {
  const u = emptyUsage();
  try {
    add(u, (JSON.parse(body) as { usage?: ApiUsage }).usage, "all");
  } catch {
    /* not JSON: no usage */
  }
  return u;
}

/**
 * Incremental usage parser for a streaming (SSE) Messages API response.
 * Input tokens come in message_start; output tokens in message_delta (cumulative, so the last one wins).
 */
export class SseUsageParser {
  private buf = "";
  private start = emptyUsage();
  private lastOutput = 0;

  push(chunk: string) {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      try {
        const ev = JSON.parse(line.slice(5).trim()) as { type?: string; message?: { usage?: ApiUsage }; usage?: ApiUsage };
        if (ev.type === "message_start") add(this.start, ev.message?.usage, "all");
        if (ev.type === "message_delta" && ev.usage?.output_tokens !== undefined) this.lastOutput = ev.usage.output_tokens;
      } catch {
        /* partial or non-JSON data line */
      }
    }
  }

  result(): Usage {
    return { ...this.start, outputTokens: Math.max(this.start.outputTokens, this.lastOutput) };
  }
}
