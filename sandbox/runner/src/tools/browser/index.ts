import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { classifyStep, type BrowserAction, type BrowserStepKind } from "./classify";
import { snapshotInPage, type ElementInfo } from "./refs";

export type BrowserInput =
  | { action: "navigate"; url: string }
  | { action: "read_page"; mode?: "text" | "interactive" }
  | { action: "click"; ref: string }
  | { action: "type"; ref: string; text: string; submit?: boolean }
  | { action: "select"; ref: string; value: string }
  | { action: "scroll"; direction: "up" | "down" }
  | { action: "screenshot" }
  | { action: "back" }
  | { action: "tabs"; op: "list" | "new" | "switch" | "close"; id?: string }
  | { action: "handoff"; reason: string };

/** What the person does in the live view while they're in control. */
export type TakeoverInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "type"; text: string }
  | { kind: "key"; key: string }
  | { kind: "scroll"; dy: number };

export interface BrowserFrame {
  url: string;
  title: string;
  /** JPEG, base64. */
  jpeg: string;
}

export interface BrowserResult {
  ok: boolean;
  text: string;
  /** For the screenshot action: the image goes to the model. */
  image?: string;
}

export interface BrowserOptions {
  workspace: string;
  /** The browser's own egress proxy (username/password are sent by Playwright, not on the command line). */
  proxy?: { server: string; username: string; password: string };
  executablePath?: string;
  channel?: string;
  /** Asks the person (through the normal permission channel) before a step that needs them. */
  checkStep: (kind: BrowserStepKind, details: { host: string; url: string; element: string }) => Promise<{ allow: boolean; message?: string }>;
  /** The latest screen, for the live view. */
  onFrame?: (f: BrowserFrame) => void;
  /** Hands control to the person; resolves when they click Done. */
  onHandoff: (reason: string) => Promise<void>;
  limits?: { tabs?: number; actionsPerRun?: number; navigationMs?: number };
}

const VIEWPORT = { width: 1280, height: 800 };
/** A normal desktop Chrome: the headless default announces itself and gets blocked more. */
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const TEXT_LIMIT = 40_000;

function wrap(source: string, content: string) {
  const safe = content.replace(/<\s*\/?\s*untrusted\b[^>]*>/gi, "[tag removed]");
  return `<untrusted source="${source.replace(/"/g, "&quot;")}" fetched="${new Date().toISOString()}">\n${safe}\n</untrusted>`;
}

/**
 * The sandbox's browser: one Chromium with a profile in the workspace (sign-ins last for the session),
 * reached through its own proxy. Every step that would submit, pay, send or delete asks first;
 * passwords, card numbers and CAPTCHAs are refused and handed to the person.
 */
/**
 * The page-side snapshot as source text. Loaders like tsx (esbuild keepNames) wrap inner functions in
 * __name(...), which doesn't exist in the page, so it gets a no-op there.
 */
const IN_PAGE_SNAPSHOT = `(() => { const __name = (f) => f; return (${snapshotInPage.toString()})(300); })()`;

export class BrowserController {
  private context?: BrowserContext;
  private launching?: Promise<BrowserContext>;
  private readonly tabIds = new Map<Page, string>();
  private nextTab = 1;
  private active?: Page;
  private elements = new Map<string, ElementInfo>();
  private captcha = false;
  private actions = 0;
  private takeover = false;

  constructor(private readonly o: BrowserOptions) {}

  get limits() {
    return { tabs: this.o.limits?.tabs ?? 5, actionsPerRun: this.o.limits?.actionsPerRun ?? 200, navigationMs: this.o.limits?.navigationMs ?? 30_000 };
  }

  /** Call when a run starts: the action limit is per run. */
  newRun() {
    this.actions = 0;
  }

  get inTakeover() {
    return this.takeover;
  }

  async run(input: BrowserInput): Promise<BrowserResult> {
    if (++this.actions > this.limits.actionsPerRun) return { ok: false, text: `Browser action limit reached for this run (${this.limits.actionsPerRun}).` };
    try {
      const r = await this.dispatch(input);
      if (input.action !== "tabs" || input.op !== "list") void this.frame();
      return r;
    } catch (err) {
      const msg = err instanceof Error ? err.message.split("\n")[0]! : String(err);
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY|ERR_CONNECTION_REFUSED/.test(msg)) {
        return { ok: false, text: `Couldn't open that page: the browser's proxy refused it (private or local addresses and unusual ports aren't allowed). ${msg}` };
      }
      return { ok: false, text: msg };
    }
  }

  /** Applies one input from the person while they're in control. */
  async input(ev: TakeoverInput) {
    const page = await this.page();
    if (ev.kind === "click") await page.mouse.click(Math.max(0, Math.min(VIEWPORT.width, ev.x)), Math.max(0, Math.min(VIEWPORT.height, ev.y)));
    else if (ev.kind === "type") await page.keyboard.type(ev.text.slice(0, 2000));
    else if (ev.kind === "key") await page.keyboard.press(ev.key);
    else if (ev.kind === "scroll") await page.mouse.wheel(0, Math.max(-2000, Math.min(2000, ev.dy)));
    await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
    await this.frame();
  }

  /** Sends the current screen to the live view. */
  async frame() {
    if (!this.o.onFrame || !this.context) return;
    const page = this.active;
    if (!page || page.isClosed()) return;
    try {
      const jpeg = (await page.screenshot({ type: "jpeg", quality: 60, timeout: 10_000 })).toString("base64");
      this.o.onFrame({ url: page.url(), title: await page.title().catch(() => ""), jpeg });
    } catch {
      /* the page may be mid-navigation; the next step sends a frame */
    }
  }

  async close() {
    await this.context?.close().catch(() => undefined);
    this.context = undefined;
  }

  private async page(): Promise<Page> {
    if (this.active && !this.active.isClosed()) return this.active;
    const ctx = await this.ctx();
    this.active = ctx.pages().find((p) => !p.isClosed()) ?? (await ctx.newPage());
    return this.active;
  }

  private ctx(): Promise<BrowserContext> {
    if (this.context) return Promise.resolve(this.context);
    this.launching ??= (async () => {
      const profile = path.join(this.o.workspace, ".browser-profile");
      const downloads = path.join(this.o.workspace, "downloads");
      mkdirSync(profile, { recursive: true });
      mkdirSync(downloads, { recursive: true });
      const launch = (channel = this.o.channel) => chromium.launchPersistentContext(profile, {
        headless: true,
        viewport: VIEWPORT,
        userAgent: USER_AGENT,
        acceptDownloads: true,
        downloadsPath: downloads,
        ...(this.o.executablePath ? { executablePath: this.o.executablePath } : {}),
        ...(channel ? { channel } : {}),
        ...(this.o.proxy ? { proxy: this.o.proxy } : {}),
        args: ["--disable-dev-shm-usage"],
      });
      // Without Playwright's own Chromium (a developer machine), fall back to an installed Chrome.
      const ctx = await launch().catch((err: Error) => {
        if (this.o.channel || this.o.executablePath || !/Executable doesn't exist/i.test(err.message)) throw err;
        return launch("chrome");
      });
      ctx.setDefaultNavigationTimeout(this.limits.navigationMs);
      ctx.setDefaultTimeout(10_000);
      ctx.on("page", (p) => {
        // Pop-ups count as tabs; past the limit they're closed.
        if (ctx.pages().filter((x) => !x.isClosed()).length > this.limits.tabs) void p.close();
        else this.watch(p);
      });
      for (const p of ctx.pages()) this.watch(p);
      this.context = ctx;
      return ctx;
    })();
    return this.launching;
  }

  private watch(p: Page) {
    if (!this.tabIds.has(p)) this.tabIds.set(p, `t${this.nextTab++}`);
    p.on("framenavigated", (f) => {
      if (f === p.mainFrame() && p === this.active) this.elements.clear();
    });
    p.on("download", (d) => void d.saveAs(path.join(this.o.workspace, "downloads", path.basename(d.suggestedFilename()))).catch(() => undefined));
  }

  private openTabs(): Page[] {
    return this.context ? this.context.pages().filter((p) => !p.isClosed()) : [];
  }

  private async dispatch(input: BrowserInput): Promise<BrowserResult> {
    switch (input.action) {
      case "navigate": {
        const u = new URL(input.url);
        if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, text: "Only http and https pages can be opened." };
        const page = await this.page();
        const res = await page.goto(u.toString(), { waitUntil: "domcontentloaded" });
        this.elements.clear();
        if (res?.headers()["x-browser-proxy"] === "refused") {
          return { ok: false, text: `Couldn't open that page: the browser's proxy refused it (${(await res.text()).slice(0, 200)}).` };
        }
        return { ok: true, text: `Opened ${page.url()} (${res?.status() ?? "no status"}): "${await page.title()}". Call read_page to see it.` };
      }
      case "read_page": {
        const page = await this.page();
        if (input.mode === "text") {
          const t = await page.evaluate(() => document.body?.innerText ?? "");
          const more = t.length > TEXT_LIMIT ? `\n[${t.length - TEXT_LIMIT} more characters; scroll or use interactive mode]` : "";
          return { ok: true, text: `${page.url()} "${await page.title()}"\n${wrap(page.url(), t.slice(0, TEXT_LIMIT) + more)}` };
        }
        const snap = (await page.evaluate(IN_PAGE_SNAPSHOT)) as Awaited<ReturnType<typeof snapshotInPage>>;
        this.elements = new Map(snap.elements.map((e) => [e.ref, e]));
        this.captcha = snap.captcha;
        const notes = [
          snap.truncated ? "Only the first 300 elements have refs; scroll and read again for more." : "",
          snap.captcha ? "This page shows a CAPTCHA: only the person can do that. Use action handoff." : "",
        ].filter(Boolean);
        return { ok: true, text: `${page.url()} "${await page.title()}"\n${wrap(page.url(), snap.lines.join("\n") || "(no interactive elements)")}${notes.length ? `\n${notes.join("\n")}` : ""}` };
      }
      case "click":
      case "type":
      case "select": {
        const page = await this.page();
        const el = this.elements.get(input.ref);
        const loc = page.locator(`[data-sf-ref="${input.ref}"]`);
        if (!el || (await loc.count()) === 0) return { ok: false, text: `Stale or unknown ref ${input.ref}: call read_page again.` };
        const kind = classifyStep(input as BrowserAction, el, { captcha: this.captcha });
        if (kind) {
          const check = await this.o.checkStep(kind, { host: new URL(page.url()).host, url: page.url(), element: `${el.role} "${el.name}"` });
          if (!check.allow) return { ok: false, text: check.message ?? "Not done: the person declined." };
        }
        if (input.action === "click") await loc.click();
        else if (input.action === "select") await loc.selectOption({ label: input.value }).catch(() => loc.selectOption(input.value));
        else {
          await loc.fill(input.text);
          if (input.submit) await loc.press("Enter");
        }
        await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
        const what = input.action === "type" ? `Typed into ${el.role} "${el.name}"${input.submit ? " and pressed Enter" : ""}` : input.action === "select" ? `Selected "${input.value}" in "${el.name}"` : `Clicked ${el.role} "${el.name}"`;
        const title = (await page.title().catch(() => "")).slice(0, 200);
        return { ok: true, text: `${what}. Now at ${page.url()}${title ? ` "${title}"` : ""}. Refs may have changed: call read_page before the next click.` };
      }
      case "scroll": {
        const page = await this.page();
        await page.mouse.wheel(0, input.direction === "down" ? 700 : -700);
        return { ok: true, text: `Scrolled ${input.direction}.` };
      }
      case "screenshot": {
        const page = await this.page();
        const image = (await page.screenshot({ type: "jpeg", quality: 60 })).toString("base64");
        return { ok: true, text: `Screenshot of ${page.url()}`, image };
      }
      case "back": {
        const page = await this.page();
        await page.goBack({ waitUntil: "domcontentloaded" });
        this.elements.clear();
        return { ok: true, text: `Back at ${page.url()}.` };
      }
      case "tabs": {
        await this.page();
        const tabs = this.openTabs();
        if (input.op === "list") {
          return { ok: true, text: tabs.map((p) => `${this.tabIds.get(p)}${p === this.active ? " (current)" : ""} ${p.url()}`).join("\n") };
        }
        if (input.op === "new") {
          if (tabs.length >= this.limits.tabs) return { ok: false, text: `At most ${this.limits.tabs} tabs: close one first.` };
          this.active = await this.context!.newPage();
          this.elements.clear();
          return { ok: true, text: `Opened tab ${this.tabIds.get(this.active)}.` };
        }
        const target = tabs.find((p) => this.tabIds.get(p) === input.id);
        if (!target) return { ok: false, text: `No tab ${input.id}. Tabs: ${tabs.map((p) => this.tabIds.get(p)).join(", ")}` };
        if (input.op === "switch") {
          this.active = target;
          await target.bringToFront();
          this.elements.clear();
          return { ok: true, text: `Switched to ${input.id}: ${target.url()}` };
        }
        await target.close();
        if (target === this.active) this.active = undefined;
        return { ok: true, text: `Closed ${input.id}.` };
      }
      case "handoff": {
        await this.page();
        this.takeover = true;
        void this.frame();
        try {
          await this.o.onHandoff(input.reason);
        } finally {
          this.takeover = false;
        }
        this.elements.clear();
        return { ok: true, text: `The person finished: ${input.reason}. Continue from here; call read_page to see where things are.` };
      }
    }
  }
}
