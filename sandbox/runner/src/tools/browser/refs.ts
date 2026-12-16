/** What the tool knows about an element it gave a ref to: enough to act on it and to classify the action. */
export interface ElementInfo {
  ref: string;
  role: string;
  name: string;
  tag: string;
  /** input type, lowercase. */
  type?: string;
  autocomplete?: string;
  href?: string;
  /** Inside a <form>. */
  inForm: boolean;
  /** A button or input that submits its form. */
  isSubmit: boolean;
}

export interface PageSnapshot {
  /** Lines for the agent: headings for context, then "[e12] button "Buy now"". */
  lines: string[];
  elements: ElementInfo[];
  /** A CAPTCHA is on the page (reCAPTCHA, hCaptcha, Turnstile, or a "verify you are human" check). */
  captcha: boolean;
  truncated: boolean;
}

/**
 * Runs in the page (page.evaluate). Gives every visible interactive element a short ref, stored as
 * data-sf-ref so the tool can find it again, and describes it by role and accessible name. Hidden
 * elements get no ref: a page can't steer the agent with text a person can't see.
 */
export function snapshotInPage(limit: number): PageSnapshot {
  for (const el of Array.from(document.querySelectorAll("[data-sf-ref]"))) el.removeAttribute("data-sf-ref");

  const visible = (el: Element): boolean => {
    if (!(el instanceof HTMLElement)) return true;
    if (el.closest("[hidden],[aria-hidden='true'],[inert]")) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const nameOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return text(aria);
    const by = el.getAttribute("aria-labelledby");
    if (by) return text(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const labels = el.labels ? Array.from(el.labels).map((l) => l.textContent).join(" ") : "";
      if (text(labels)) return text(labels);
      if (el instanceof HTMLInputElement && ["submit", "button", "reset"].includes(el.type)) return text(el.value) || el.type;
      return text(el.getAttribute("placeholder")) || text(el.getAttribute("title")) || text(el.getAttribute("name"));
    }
    if (el instanceof HTMLImageElement) return text(el.alt);
    return text((el as HTMLElement).innerText ?? el.textContent).slice(0, 120) || text(el.getAttribute("title")) || text(el.querySelector("img")?.getAttribute("alt"));
  };
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = (el as HTMLInputElement).type;
      if (["submit", "button", "reset", "image"].includes(t)) return "button";
      if (t === "checkbox" || t === "radio") return t;
      return t === "search" ? "searchbox" : "textbox";
    }
    if ((el as HTMLElement).isContentEditable) return "textbox";
    return tag;
  };

  const selector = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=''],[contenteditable=true],h1,h2,h3";
  const lines: string[] = [];
  const elements: ElementInfo[] = [];
  let n = 0;
  let truncated = false;
  for (const el of Array.from(document.querySelectorAll(selector))) {
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (/^h[1-3]$/.test(tag)) {
      const t = text((el as HTMLElement).innerText);
      if (t) lines.push(`${"#".repeat(Number(tag[1]))} ${t.slice(0, 150)}`);
      continue;
    }
    if (elements.length >= limit) {
      truncated = true;
      break;
    }
    const ref = `e${++n}`;
    el.setAttribute("data-sf-ref", ref);
    const input = el instanceof HTMLInputElement ? el : null;
    const form = (el as HTMLInputElement).form ?? el.closest("form");
    const isSubmit = (el instanceof HTMLButtonElement && (el.type === "submit" || (!el.getAttribute("type") && !!form))) || (!!input && (input.type === "submit" || input.type === "image"));
    const info: ElementInfo = {
      ref, role: roleOf(el), name: nameOf(el), tag,
      ...(input ? { type: input.type.toLowerCase() } : {}),
      ...(el.getAttribute("autocomplete") ? { autocomplete: el.getAttribute("autocomplete")!.toLowerCase() } : {}),
      ...(el instanceof HTMLAnchorElement ? { href: el.href } : {}),
      inForm: !!form, isSubmit,
    };
    elements.push(info);
    let line = `[${ref}] ${info.role} "${info.name}"`;
    if (input && ["checkbox", "radio"].includes(input.type)) line += input.checked ? " (checked)" : "";
    else if ((input && input.type !== "password") || el instanceof HTMLTextAreaElement) {
      const v = (el as HTMLInputElement).value;
      if (v) line += ` value="${v.slice(0, 80)}"`;
    } else if (el instanceof HTMLSelectElement) line += ` selected="${text(el.selectedOptions[0]?.textContent)}" options: ${Array.from(el.options).map((o) => text(o.textContent)).slice(0, 20).join(" | ")}`;
    if (el instanceof HTMLAnchorElement && el.href) line += ` -> ${el.href.slice(0, 120)}`;
    lines.push(line);
  }
  const captcha =
    !!document.querySelector("iframe[src*='recaptcha'],iframe[src*='hcaptcha'],iframe[src*='challenges.cloudflare.com'],.g-recaptcha,.h-captcha,.cf-turnstile") ||
    /verify (that )?you('| a)re (a )?human|are you a robot|i'm not a robot/i.test(document.body?.innerText ?? "");
  return { lines, elements, captcha, truncated };
}
