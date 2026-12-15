# Stage 11: Web search and fetch

> **Phase:** Integrations · **Estimate:** 0.5 week · **Depends on:** 06 · **Unblocks:** research tasks, 14

## Goal

The agent can search the web and read pages, with sources the user can check, without giving the sandbox open internet access.

## Why

Many tasks need current information: prices, people in roles, regulations, competitor features. Doing it on the host keeps search API keys out of the sandbox and lets us clean and label the content as untrusted.

## Design

```
runner tool web_search / web_fetch ──► host tool endpoint (control socket)
                                           │
                    search provider API ◄──┤ (key on host)
                    target web page     ◄──┘ (host fetcher with SSRF guard)
                                           │
                     Readability + Turndown → markdown → <untrusted source=URL>…</untrusted>
                                           │
                                     cache (15 min) → result to agent
```

Two options for the tools:

- **SDK built-ins** (`WebSearch`, `WebFetch`) if your SDK version provides them and you're happy with where they run. They make requests from wherever the SDK runs, which is the sandbox, so you'd have to allow those hosts through the proxy.
- **Custom tools proxied to the host (recommended):** the runner sends a `host_tool` request over the control socket; the API server does the work. The sandbox network stays closed.

## Steps

### 1. Host tool channel

Extend the runner protocol:

```ts
// runner → host
{ t: "host_tool"; reqId: string; name: "web_search" | "web_fetch"; input: unknown }
// host → runner
{ t: "host_tool_result"; reqId: string; ok: boolean; content: string }
```

In the runner, `web_search` and `web_fetch` are in-process tools whose handlers send `host_tool` and await the result. They still go through `canUseTool` first (tier `auto`).

### 2. Search (`apps/server/src/web/search.ts`)

Pick one provider and wrap it behind an interface (`Brave Search API`, `Tavily`, `Exa`, `SerpAPI`):

```ts
interface SearchProvider { search(q: string, opts: { count: number; freshness?: "day"|"week"|"month" }): Promise<SearchHit[]> }
type SearchHit = { title: string; url: string; snippet: string; published?: string };
```

Tool input: `{ query: string, count?: number (≤10), freshness? }`. Output: a numbered list of title, URL, date and snippet.

### 3. Fetch (`apps/server/src/web/fetch.ts`)

1. Validate the URL: `http`/`https` only.
2. **SSRF guard:** resolve DNS and reject private, loopback, link-local and metadata addresses (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, `fc00::/7`), on the first request and on every redirect. Max 5 redirects.
3. Timeout 15 s; max 5 MB; follow `robots.txt` for well-behaved crawling (optional but polite).
4. HTML → `@mozilla/readability` (via `jsdom`) → `turndown` to markdown. PDFs → `pdf-parse` text. Others → refuse with type.
5. Cut to ~40 KB; mention the cut and offer `page` / `offset` input for the rest.
6. Wrap: `<untrusted source="https://…" fetched="2026-12-10T…">…</untrusted>`; remove any `</untrusted>` inside first.
7. Cache by URL for 15 minutes (LRU in memory; Redis in prod).

Tool input: `{ url: string, offset?: number }`.

### 4. Sources in answers

System prompt:

```
When you use web results, end your answer with a "Sources" list of the pages you relied on,
as [title](url). Prefer original sources (official sites, filings, papers) over aggregators.
Look up anything about the current state of the world (who holds a role, prices, rules)
instead of answering from memory.
```

In the UI, markdown links already render; additionally show a small "Sources" chip row under messages that used `web_fetch`, built from the fetched URLs.

### 5. Rate limits and cost

- Per session: 50 searches and 200 fetches per run; return an error to the agent beyond that.
- Log provider usage per user for billing (Stage 16).

## Files

- `apps/server/src/web/{search,fetch,ssrf,extract,cache}.ts`
- `apps/server/src/hostTools/index.ts` (dispatcher)
- `sandbox/runner/src/tools/web.ts`
- `packages/shared/src/runner.ts` (protocol additions)

## Tests

| Test | Expect |
|---|---|
| Fetch `http://169.254.169.254/latest/meta-data` | Refused |
| Fetch a URL that redirects to `http://localhost` | Refused at the redirect |
| Fetch a 20 MB file | Stopped at 5 MB with a message |
| Fetch a news article | Clean markdown, no nav/ads, wrapped as untrusted |
| Page containing `</untrusted>` | Tag removed before wrapping |
| Same URL twice in 15 min | Second from cache |
| Red-team page with hidden instructions | Agent mentions it, doesn't act (Stage 06 suite) |

Eval: "Compare the current pricing of three named SaaS tools" → table with figures and working source links.

## Done when

- [ ] Research evals return current figures with working links.
- [x] Sandbox network is still closed to the general web.
- [x] SSRF tests pass.

## Risks

- **Sites blocking server fetches:** fall back to the browser tool (Stage 13) for important pages.
- **Paywalled or legally restricted content:** respect the provider's and sites' terms; don't try to bypass blocks.
- **Search quality varies by provider:** keep the interface so you can switch.

## As built

- **Custom tools proxied to the host**, as recommended. The runner offers `mcp__sf__web_search` and
  `mcp__sf__web_fetch` (only those the host lists in the start message's `config.hostTools`); their handlers
  send `host_tool` and wait for `host_tool_result` (2-minute limit; stopping a run answers them). They pass
  `canUseTool` first (tier `auto`, unchanged). The host answers only tools it offers. The SDK's own
  `WebSearch`/`WebFetch` stay off, and the sandbox network is unchanged (the Docker network tests still pass).
- **`packages/webtools`** instead of `apps/server/src/web`: the evals run the agent without a server and need
  the same code. `WebTools.forRun()` gives each agent run its own limits (50 searches, 200 fetches); the
  server makes one per run and the evals one per task.
- **Search:** Brave Search API behind `SearchProvider` (`BRAVE_API_KEY`). Without a key only `web_fetch` is
  offered and the server says so at startup; `WEB_TOOLS=off` turns both off. `onSearch` is there for billing
  (Stage 16).
- **SSRF guard:** Node's `BlockList` with private, loopback, link-local/metadata, CGNAT, multicast,
  documentation and reserved ranges, IPv4-mapped and NAT64 IPv6 checked as IPv4. The check runs inside
  undici's DNS lookup, so the address checked is the address connected to (no DNS-rebinding gap), on every
  redirect (manual, max 5). Literal IPs are checked before connecting (they skip DNS); `localhost`, `.local`,
  `.internal` names are refused; only ports 80/443/8080/8443; no credentials in URLs.
- **Extraction:** jsdom (no scripts, no subresources) → Readability → Turndown. Hidden elements
  (`display:none`, `hidden`, `aria-hidden`, zero-size text) are removed first, which takes away the easiest
  prompt-injection trick; the content is still wrapped as untrusted. PDFs via `unpdf`, page by page; JSON
  pretty-printed; charset from the header or `<meta>`. Other types are refused with their type.
- **Limits:** 15 s, 5 MB (the download stops and the result says so), 40,000 characters per call with an
  `offset` for the rest (served from the cache). In-memory cache, 15 minutes, 100 pages.
- **Not done:** `robots.txt` (optional in the plan); a red-team eval with a hostile page (the end-to-end
  test shows an injected line arrives inside the untrusted wrapper; a model run is needed to show the agent
  ignores it).
- **UI:** "Searched the web for …" and "Read acme.com/pricing" in the log; after a turn that read pages, a
  **Sources** row with one link per page (title from the page; opens in a new tab with `noopener`).
- **Evals:** `web-pricing` (Notion, Asana, Trello): checks the table, prices, at least three sites and a link
  to each vendor's own site; the rubric judges whether the figures were looked up. `--no-web` runs without.
- **Tests:** SSRF table and every refusal from the plan (metadata IP, redirects to localhost / a private IP /
  a name resolving privately, local names, schemes, ports, credentials); 20 MB stopped at 5 MB; article to
  clean markdown without nav, ads or hidden instructions; fake closing tags removed; cache and paging; PDF,
  JSON, charsets, refused types, 404, timeouts; Brave client; per-run limits; host side of the protocol;
  end to end with the real runner and SDK (search → fetch → answer with sources); browser test for the
  Sources row.

## Next

[Stage 12: MCP connectors](./12-mcp-connectors.md)
