/** Turns a task's first message into a short title, or null if it can't. */
export type Titler = (firstMessage: string) => Promise<string | null>;

/** The first line of the message, cut at a word boundary: the title until a better one arrives. */
export function provisionalTitle(text: string, max = 60): string {
  const line = text.trim().split(/\n/)[0]!.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).trimEnd()}…`;
}

const INSTRUCTIONS =
  "You name tasks. Reply with a title of 3 to 6 words for the task below: plain words, sentence case, " +
  "no quotes, no trailing punctuation. Reply with the title only.";

/** Cleans what the model sent back; null if it isn't a usable title. */
export function cleanTitle(raw: string): string | null {
  const t = raw.trim().split(/\n/)[0]!.replace(/^["'“‘`*#\s]+|["'”’`*.\s]+$/g, "").replace(/^title:\s*/i, "").trim();
  if (!t || t.length > 80) return null;
  return t;
}

/**
 * Asks a fast model for a title via the Messages API. Uses the server's own key, outside any
 * sandbox (the task text is already on the server). Gives up after a few seconds.
 */
export function modelTitler(o: { apiKey: string; model: string; baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch }): Titler {
  const doFetch = o.fetch ?? fetch;
  return async (firstMessage) => {
    const res = await doFetch(`${(o.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": o.apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: o.model,
        max_tokens: 30,
        system: INSTRUCTIONS,
        messages: [{ role: "user", content: `<task>\n${firstMessage.slice(0, 4000)}\n</task>` }],
      }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
    });
    if (!res.ok) throw new Error(`title request failed: ${res.status}`);
    const body = (await res.json()) as { content?: { type: string; text?: string }[] };
    return cleanTitle(body.content?.find((c) => c.type === "text")?.text ?? "");
  };
}
