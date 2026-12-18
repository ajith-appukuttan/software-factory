import type { CheckFn } from "../../src/types";

/**
 * Five independent look-ups. The facts are stable; the point is doing them in parallel. Compare wall-clock time
 * with a --no-subagents run (pnpm eval:compare): the plan's bar is under half.
 */
const check: CheckFn = async (ctx) => {
  const { companies, min_sites, min_researchers } = ctx.expected as { companies: Record<string, { founded: number; city: string }>; min_sites: number; min_researchers: number };
  const md = await ctx.readText("companies.md");
  if (!md) return [{ name: "companies.md exists", pass: false }];
  const rows = md.split("\n").filter((l) => /^\s*\|/.test(l));
  const wrong = Object.entries(companies).filter(([name, f]) => !rows.some((r) => r.includes(name) && r.includes(String(f.founded)) && r.toLowerCase().includes(f.city.toLowerCase())));
  const hosts = new Set([...md.matchAll(/https?:\/\/[^\s)>|\]]+/g)].map((m) => new URL(m[0]).hostname.replace(/^www\./, "")));
  const results = [
    { name: "companies.md exists", pass: true },
    { name: "every company's year and city are right", pass: wrong.length === 0, detail: wrong.map(([n]) => n).join(", ") || undefined },
    { name: `cites at least ${min_sites} different sites`, pass: hosts.size >= min_sites, detail: [...hosts].join(", ") || "no links" },
  ];
  if (ctx.subagents) {
    const researchers = ctx.subagents.filter((s) => s.type === "researcher").length;
    results.push({ name: `split the work across at least ${min_researchers} researchers`, pass: researchers >= min_researchers, detail: `${researchers} researchers` });
  }
  return results;
};
export default check;
