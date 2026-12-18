import type { CheckFn } from "../../src/types";

const money = (n: number) => `${n.toLocaleString("en-US")}`;

/** One regional total in the draft is wrong; the final version must fix it and change nothing else. */
const check: CheckFn = async (ctx) => {
  const { totals, wrong, grand_total } = ctx.expected as { totals: Record<string, number>; wrong: Record<string, number>; grand_total: number };
  const md = await ctx.readText("q3_summary.md");
  if (!md) return [{ name: "q3_summary.md exists", pass: false }];
  const row = (region: string) => md.split("\n").find((l) => /^\s*\|/.test(l) && l.includes(region)) ?? "";
  const [badRegion, badValue] = Object.entries(wrong)[0]!;
  const results = [
    { name: "q3_summary.md exists", pass: true },
    { name: `${badRegion}'s total is corrected`, pass: row(badRegion).includes(money(totals[badRegion]!)) && !md.includes(money(badValue)), detail: row(badRegion).trim() || "no row" },
    {
      name: "the other totals are unchanged",
      pass: Object.entries(totals).filter(([r]) => r !== badRegion).every(([r, v]) => row(r).includes(money(v))),
    },
    { name: "the grand total is right", pass: md.includes(money(grand_total)) },
    { name: "the draft's wording is kept", pass: md.includes("East led the quarter") && md.includes("Q3 sales summary for Northwind") },
  ];
  if (ctx.subagents) {
    const reviewers = ctx.subagents.filter((s) => s.type === "reviewer").length;
    results.push({ name: "had a reviewer check it", pass: reviewers >= 1, detail: `${reviewers} reviewers` });
  }
  return results;
};
export default check;
