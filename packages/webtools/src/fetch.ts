import type { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { TtlCache } from "./cache";
import { htmlToMarkdown, pdfToText } from "./extract";
import { BlockedAddressError, guardedLookup, publicOnly, type AddressCheck } from "./ssrf";
import { wrapUntrusted } from "./untrusted";

export interface FetcherOptions {
  /** Which resolved addresses may be connected to. Default: public addresses only. */
  allow?: AddressCheck;
  /** Ports that may be fetched. Default 80, 443, 8080, 8443; "any" for tests. */
  ports?: number[] | "any";
  /** DNS lookup (swappable for tests). */
  resolve?: typeof dnsLookup;
  timeoutMs?: number;
  maxBytes?: number;
  /** Characters of page text returned per call. */
  pageChars?: number;
  cacheTtlMs?: number;
  maxRedirects?: number;
  userAgent?: string;
  now?: () => Date;
}

/** A fetched page, as text. */
export interface Page {
  url: string;
  finalUrl: string;
  title: string;
  contentType: string;
  text: string;
  fetchedAt: Date;
  /** Set when the download stopped at maxBytes. */
  cutAtBytes?: number;
}

export type FetchResult = { ok: true; content: string; page: Page } | { ok: false; content: string };

const TEXT_TYPES = /^(text\/(plain|markdown|csv|xml)|application\/(json|xml|ld\+json|rss\+xml|atom\+xml))\b/;
const HTML_TYPES = /^(text\/html|application\/xhtml\+xml)\b/;

class FetchProblem extends Error {}

/**
 * Fetches web pages for the agent, from the host. Refuses anything but http(s) to public addresses
 * (checked on every hop, against the address actually connected to), caps time and size, turns pages
 * into readable markdown, wraps them as untrusted, and caches them for 15 minutes.
 */
export class WebFetcher {
  private readonly o: Required<Omit<FetcherOptions, "resolve">> & Pick<FetcherOptions, "resolve">;
  private readonly agent: Agent;
  private readonly cache: TtlCache<Page>;

  constructor(opts: FetcherOptions = {}) {
    this.o = {
      allow: opts.allow ?? publicOnly,
      ports: opts.ports ?? [80, 443, 8080, 8443],
      resolve: opts.resolve,
      timeoutMs: opts.timeoutMs ?? 15_000,
      maxBytes: opts.maxBytes ?? 5 * 1024 * 1024,
      pageChars: opts.pageChars ?? 40_000,
      cacheTtlMs: opts.cacheTtlMs ?? 15 * 60_000,
      maxRedirects: opts.maxRedirects ?? 5,
      userAgent: opts.userAgent ?? "SoftwareFactoryBot/0.1 (+fetches pages a user asked their assistant to read)",
      now: opts.now ?? (() => new Date()),
    };
    this.agent = new Agent({
      connect: { lookup: guardedLookup(this.o.allow, this.o.resolve) as never, timeout: this.o.timeoutMs },
      headersTimeout: this.o.timeoutMs,
      bodyTimeout: this.o.timeoutMs,
    });
    this.cache = new TtlCache<Page>(this.o.cacheTtlMs, 100, () => this.o.now().getTime());
  }

  /** The page as the agent sees it: a header, then up to pageChars characters from offset, wrapped as untrusted. */
  async fetch(url: string, offset = 0): Promise<FetchResult> {
    let page: Page;
    try {
      page = this.cache.get(url) ?? (await this.load(url));
      this.cache.set(url, page);
    } catch (err) {
      return { ok: false, content: `Couldn't fetch ${url}: ${err instanceof Error ? err.message : String(err)}` };
    }
    const total = page.text.length;
    const start = Math.max(0, Math.min(offset, total));
    const end = Math.min(total, start + this.o.pageChars);
    const lines = [`Title: ${page.title || "(none)"}`, `URL: ${page.finalUrl}`];
    if (page.finalUrl !== page.url) lines.push(`(redirected from ${page.url})`);
    if (start > 0 || end < total) {
      lines.push(`Showing characters ${start}-${end} of ${total}.${end < total ? ` For more, call web_fetch again with offset ${end}.` : ""}`);
    }
    if (page.cutAtBytes) lines.push(`The download stopped at ${Math.round(page.cutAtBytes / 1024 / 1024)} MB; the rest of the page wasn't read.`);
    return { ok: true, page, content: `${lines.join("\n")}\n\n${wrapUntrusted(page.finalUrl, page.text.slice(start, end), page.fetchedAt)}` };
  }

  async close() {
    await this.agent.close();
  }

  private checkUrl(raw: string): URL {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new FetchProblem("that isn't a valid URL");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchProblem(`only http and https pages can be fetched (not ${u.protocol})`);
    if (u.username || u.password) throw new FetchProblem("URLs with a username or password aren't fetched");
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    if (this.o.ports !== "any" && !this.o.ports.includes(port)) throw new FetchProblem(`port ${port} isn't allowed`);
    // A literal IP never goes through DNS, so check it here.
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !this.o.allow(host, host)) throw new BlockedAddressError(host, host);
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new FetchProblem(`${host} is a local name; not fetched`);
    return u;
  }

  private async load(url: string): Promise<Page> {
    let current = this.checkUrl(url);
    for (let hop = 0; ; hop++) {
      const signal = AbortSignal.timeout(this.o.timeoutMs);
      let res;
      try {
        res = await undiciFetch(current, {
          dispatcher: this.agent,
          redirect: "manual",
          signal,
          headers: { "user-agent": this.o.userAgent, accept: "text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5" },
        });
      } catch (err) {
        const cause = (err as { cause?: unknown }).cause;
        if (cause instanceof BlockedAddressError) throw cause;
        if ((err as Error).name === "TimeoutError" || (err as Error).name === "AbortError") throw new FetchProblem(`no response within ${this.o.timeoutMs / 1000} s`);
        throw new FetchProblem(cause instanceof Error ? cause.message : (err as Error).message);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel();
        if (hop >= this.o.maxRedirects) throw new FetchProblem(`more than ${this.o.maxRedirects} redirects`);
        current = this.checkUrl(new URL(res.headers.get("location")!, current).toString());
        continue;
      }
      if (res.status >= 400) {
        await res.body?.cancel();
        throw new FetchProblem(`the site answered ${res.status} ${res.statusText}`.trim());
      }
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      const isHtml = HTML_TYPES.test(contentType);
      const isPdf = contentType.startsWith("application/pdf");
      if (!isHtml && !isPdf && !TEXT_TYPES.test(contentType) && contentType !== "") {
        await res.body?.cancel();
        throw new FetchProblem(`it's a ${contentType.split(";")[0]} file, which web_fetch can't read`);
      }
      const { bytes, cut } = await this.readCapped(res.body as ReadableStream<Uint8Array> | null);
      const decoded = () => new TextDecoder(charset(contentType, bytes) ?? "utf-8", { fatal: false }).decode(bytes);
      let title = "";
      let text: string;
      if (isPdf) {
        if (cut) throw new FetchProblem(`the PDF is larger than ${Math.round(this.o.maxBytes / 1024 / 1024)} MB`);
        ({ title, markdown: text } = await pdfToText(bytes));
      } else if (isHtml || (contentType === "" && /^\s*<(!doctype html|html)/i.test(decoded().slice(0, 200)))) {
        ({ title, markdown: text } = htmlToMarkdown(decoded(), current.toString()));
      } else {
        text = decoded();
        if (contentType.includes("json")) {
          try {
            text = JSON.stringify(JSON.parse(text), null, 2);
          } catch {
            /* keep as sent */
          }
        }
      }
      return { url, finalUrl: current.toString(), title, contentType, text, fetchedAt: this.o.now(), ...(cut ? { cutAtBytes: this.o.maxBytes } : {}) };
    }
  }

  private async readCapped(body: ReadableStream<Uint8Array> | null): Promise<{ bytes: Uint8Array; cut: boolean }> {
    if (!body) return { bytes: new Uint8Array(), cut: false };
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > this.o.maxBytes) {
        chunks.push(value.subarray(0, this.o.maxBytes - size));
        size = this.o.maxBytes;
        await reader.cancel();
        return { bytes: concat(chunks, size), cut: true };
      }
      chunks.push(value);
      size += value.length;
    }
    return { bytes: concat(chunks, size), cut: false };
  }
}

function concat(chunks: Uint8Array[], size: number) {
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The charset from the Content-Type header, or from a <meta> tag near the top of the page. */
function charset(contentType: string, bytes: Uint8Array): string | undefined {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return supported(fromHeader);
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  return fromMeta ? supported(fromMeta) : undefined;
}

function supported(label: string) {
  try {
    new TextDecoder(label);
    return label;
  } catch {
    return undefined;
  }
}
