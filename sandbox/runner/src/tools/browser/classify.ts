import type { ElementInfo } from "./refs";

/** Steps that need the person's yes (ask) or that only the person may do (never). */
export type BrowserStepKind = "enter_password" | "enter_card" | "solve_captcha" | "submit" | "purchase" | "send" | "delete";

export type BrowserAction =
  | { action: "click"; ref: string }
  | { action: "type"; ref: string; text: string; submit?: boolean }
  | { action: "select"; ref: string; value: string };

const PURCHASE = /\b(buy|pay|place (your )?order|purchase|checkout|check out|book now|complete (booking|order|purchase)|subscribe|confirm (and )?pay)\b/i;
const SEND = /\b(send|post|publish|share|reply|tweet|submit (review|comment))\b/i;
const DELETE = /\b(delete|remove|cancel (my )?(account|subscription|order)|deactivate|close (my )?account)\b/i;
const CARD_FIELD = /\b(card ?number|credit card|debit card|cvc|cvv|security code|expir(y|ation))\b/i;

/**
 * What a step would do, from the element it touches and the page it's on. Undefined means an ordinary
 * step (navigate, read, scroll, a plain click) that runs without asking.
 */
export function classifyStep(step: BrowserAction, el: ElementInfo, page: { captcha: boolean }): BrowserStepKind | undefined {
  if (page.captcha) return "solve_captcha";
  const ac = el.autocomplete ?? "";
  if (step.action === "type") {
    if (el.type === "password" || /\b(current|new)-password\b/.test(ac) || /\bone-time-code\b/.test(ac)) return "enter_password";
    if (/\bcc-/.test(ac) || CARD_FIELD.test(el.name)) return "enter_card";
  }
  const label = el.name;
  const acts = step.action === "click" || (step.action === "type" && step.submit);
  if (acts && step.action === "click") {
    if (PURCHASE.test(label)) return "purchase";
    if (DELETE.test(label)) return "delete";
    if (SEND.test(label) && el.role !== "link") return "send";
  }
  if (acts && (el.isSubmit || (step.action === "type" && el.inForm))) return "submit";
  return undefined;
}
