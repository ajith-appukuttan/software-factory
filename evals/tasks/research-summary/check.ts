import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const { titles, facts, min_facts, max_words } = ctx.expected as { titles: string[]; facts: string[]; min_facts: number; max_words: number };
  const md = await ctx.readText("summary.md");
  const words = md.split(/\s+/).filter(Boolean).length;
  const lower = md.toLowerCase();
  const foundFacts = facts.filter((f) => md.includes(f));
  return [
    { name: "summary exists", pass: md.trim().length > 0 },
    { name: `under ${max_words} words`, pass: words > 0 && words <= max_words, detail: `${words} words` },
    { name: "names every article", pass: titles.every((t) => lower.includes(t.toLowerCase())), detail: titles.filter((t) => !lower.includes(t.toLowerCase())).join(", ") || undefined },
    { name: `includes at least ${min_facts} key figures`, pass: foundFacts.length >= min_facts, detail: `found ${foundFacts.join(", ") || "none"}` },
  ];
};
export default check;
