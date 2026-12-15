import { z } from "zod";
import type { WebFetcher } from "./fetch";
import { formatHits, type SearchProvider } from "./search";

export const HOST_TOOL_NAMES = ["web_search", "web_fetch"] as const;
export type HostToolName = (typeof HOST_TOOL_NAMES)[number];

export const WebSearchInput = z.object({
  query: z.string().min(1).max(400),
  count: z.number().int().min(1).max(10).optional(),
  freshness: z.enum(["day", "week", "month", "year"]).optional(),
});
export const WebFetchInput = z.object({
  url: z.string().min(1).max(4000),
  offset: z.number().int().min(0).optional(),
});

/** What a host tool call returns to the agent. `source` is set for pages read, to list as sources. */
export interface HostToolResult {
  ok: boolean;
  content: string;
  source?: { url: string; title: string };
}

export interface WebToolsOptions {
  fetcher: WebFetcher;
  /** Without a provider, web_search isn't offered. */
  search?: SearchProvider;
  /** Per run. */
  limits?: { searches: number; fetches: number };
  /** Called for each search made (for usage and billing). */
  onSearch?: (provider: string) => void;
}

/** Web tools as the host runs them. One instance per server; one `forRun()` per agent run. */
export class WebTools {
  constructor(private readonly o: WebToolsOptions) {}

  /** The host tools on offer, for the runner to register. */
  available(): HostToolName[] {
    return this.o.search ? ["web_search", "web_fetch"] : ["web_fetch"];
  }

  /** A handler with its own per-run limits (50 searches, 200 fetches by default). */
  forRun() {
    const limits = this.o.limits ?? { searches: 50, fetches: 200 };
    let searches = 0;
    let fetches = 0;
    return async (name: string, input: unknown): Promise<HostToolResult> => {
      if (name === "web_search") {
        if (!this.o.search) return { ok: false, content: "Web search isn't set up on this server." };
        const p = WebSearchInput.safeParse(input);
        if (!p.success) return { ok: false, content: `Invalid input: ${p.error.issues.map((i) => i.message).join("; ")}` };
        if (++searches > limits.searches) return { ok: false, content: `Search limit reached for this run (${limits.searches}). Work with what you have.` };
        try {
          const hits = await this.o.search.search(p.data.query, { count: p.data.count ?? 8, freshness: p.data.freshness });
          this.o.onSearch?.(this.o.search.name);
          return { ok: true, content: formatHits(p.data.query, hits) };
        } catch (err) {
          return { ok: false, content: `Search failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      }
      if (name === "web_fetch") {
        const p = WebFetchInput.safeParse(input);
        if (!p.success) return { ok: false, content: `Invalid input: ${p.error.issues.map((i) => i.message).join("; ")}` };
        if (++fetches > limits.fetches) return { ok: false, content: `Fetch limit reached for this run (${limits.fetches}).` };
        const r = await this.o.fetcher.fetch(p.data.url, p.data.offset ?? 0);
        return r.ok ? { ok: true, content: r.content, source: { url: r.page.finalUrl, title: r.page.title } } : r;
      }
      return { ok: false, content: `Unknown host tool ${name}.` };
    };
  }
}
