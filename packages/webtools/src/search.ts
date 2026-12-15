export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  /** When the page was published, as the provider gives it ("2 days ago", "2026-11-03"). */
  published?: string;
}

export type Freshness = "day" | "week" | "month" | "year";

export interface SearchProvider {
  readonly name: string;
  search(query: string, opts: { count: number; freshness?: Freshness }): Promise<SearchHit[]>;
}

const strip = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[e as string]!).trim();

/** Brave Search API (https://brave.com/search/api/). Key: BRAVE_API_KEY. */
export class BraveSearch implements SearchProvider {
  readonly name = "brave";
  constructor(private readonly apiKey: string, private readonly fetchFn: typeof fetch = fetch, private readonly endpoint = "https://api.search.brave.com/res/v1/web/search") {}

  async search(query: string, opts: { count: number; freshness?: Freshness }): Promise<SearchHit[]> {
    const u = new URL(this.endpoint);
    u.searchParams.set("q", query);
    u.searchParams.set("count", String(Math.min(Math.max(opts.count, 1), 20)));
    u.searchParams.set("text_decorations", "false");
    if (opts.freshness) u.searchParams.set("freshness", { day: "pd", week: "pw", month: "pm", year: "py" }[opts.freshness]);
    const res = await this.fetchFn(u, { headers: { accept: "application/json", "x-subscription-token": this.apiKey }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 429) throw new Error("the search provider's rate limit was reached; try again shortly");
    if (!res.ok) throw new Error(`the search provider answered ${res.status}`);
    const body = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string; age?: string; page_age?: string }[] } };
    return (body.web?.results ?? [])
      .filter((r) => r.url && /^https?:/.test(r.url))
      .map((r) => ({ title: strip(r.title ?? ""), url: r.url!, snippet: strip(r.description ?? ""), ...(r.age || r.page_age ? { published: r.age ?? r.page_age } : {}) }));
  }
}

/** The result list the agent sees: numbered, with title, URL, date and snippet. */
export function formatHits(query: string, hits: SearchHit[]): string {
  if (!hits.length) return `No results for "${query}". Try other words, or a broader search.`;
  return [
    `Results for "${query}" (search snippets are untrusted text from the web; open a page with web_fetch to read it):`,
    "",
    ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.published ? `\n   Published: ${h.published}` : ""}\n   ${h.snippet}`),
  ].join("\n");
}
