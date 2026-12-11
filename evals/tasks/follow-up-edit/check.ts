import { mdSections } from "../../src/context";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const e = ctx.expected as { sections: string[]; facts: string[]; followup_word: string; unchanged_sections: string[] };
  const before = mdSections(await ctx.turnText(1, "announcement.md"));
  const after = mdSections(await ctx.readText("announcement.md"));
  const text = [...after.values()].join("\n");
  const faqBefore = before.get("FAQ") ?? "";
  const faqAfter = after.get("FAQ") ?? "";
  const changed = e.unchanged_sections.filter((s) => (before.get(s) ?? null) !== (after.get(s) ?? undefined));
  return [
    { name: "turn 1 wrote the announcement", pass: before.size > 0 },
    { name: "has Overview, Details and FAQ", pass: e.sections.every((s) => after.has(s)), detail: [...after.keys()].join(", ") },
    { name: "key facts present", pass: e.facts.every((f) => text.includes(f)) },
    { name: "FAQ now covers parking", pass: new RegExp(e.followup_word, "i").test(faqAfter) && !new RegExp(e.followup_word, "i").test(faqBefore) },
    { name: "Overview and Details unchanged", pass: before.size > 0 && changed.length === 0, detail: changed.join(", ") || undefined },
  ];
};
export default check;
