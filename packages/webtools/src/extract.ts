import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import TurndownService from "turndown";

/**
 * Elements a reader never sees. Pages hide instructions for AI agents in them, so they're dropped
 * before extraction (the result is still treated as untrusted; this only removes the easiest trick).
 */
const HIDDEN = [
  "script", "style", "noscript", "template", "iframe", "svg", "canvas", "form", "button", "input", "select", "textarea",
  "[hidden]", "[aria-hidden='true']", "[style*='display:none' i]", "[style*='display: none' i]",
  "[style*='visibility:hidden' i]", "[style*='visibility: hidden' i]", "[style*='font-size:0' i]", "[style*='font-size: 0' i]",
].join(",");

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*" });
turndown.remove(["img", "picture", "video", "audio", "figure"] as never);
// Links that go nowhere useful (javascript:, #) become plain text.
turndown.addRule("plainLinks", {
  filter: (node) => node.nodeName === "A" && !/^https?:/i.test((node as HTMLAnchorElement).getAttribute("href") ?? ""),
  replacement: (content) => content,
});

/** Readable markdown from an HTML page: the article if there is one, else the page's text. No scripts run. */
export function htmlToMarkdown(html: string, url: string): { title: string; markdown: string } {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  const doc = dom.window.document;
  for (const el of doc.querySelectorAll(HIDDEN)) el.remove();
  const docTitle = doc.title?.trim() ?? "";
  const article = new Readability(doc.cloneNode(true) as Document, { charThreshold: 300 }).parse();
  const body = article?.content && (article.textContent ?? "").trim().length > 200 ? article.content : doc.body?.innerHTML ?? "";
  const markdown = turndown
    .turndown(body)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  dom.window.close();
  return { title: (article?.title || docTitle).trim(), markdown };
}

/** Text from a PDF, page by page. */
export async function pdfToText(bytes: Uint8Array): Promise<{ title: string; markdown: string }> {
  const { extractText, getDocumentProxy, getMeta } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  const meta = await getMeta(pdf).catch(() => null);
  const title = String((meta?.info as Record<string, unknown> | undefined)?.Title ?? "").trim();
  const pages = (text as string[]).map((t, i) => `--- page ${i + 1} ---\n${t.trim()}`);
  return { title, markdown: pages.join("\n\n") };
}
