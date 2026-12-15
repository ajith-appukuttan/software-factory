import type { CheckFn } from "../../src/types";

/** Prices change, so the checks look at shape and sourcing; the rubric judges the rest. */
const check: CheckFn = async (ctx) => {
  const { tools, min_sites } = ctx.expected as { tools: string[]; min_sites: number };
  const md = await ctx.readText("pricing.md");
  if (!md) return [{ name: "pricing.md exists", pass: false }];
  const rows = md.split("\n").filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l));
  const links = [...md.matchAll(/\]\((https?:\/\/[^)\s]+)\)|<(https?:\/\/[^>\s]+)>|(?<![(<])\b(https?:\/\/[^\s)>|]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
  const hosts = new Set(links.map((u) => new URL(u).hostname.replace(/^www\./, "")));
  const vendorLinks = tools.filter((t) => [...hosts].some((h) => h.includes(t.toLowerCase())));
  return [
    { name: "pricing.md exists", pass: true },
    { name: "has a table with a row per tool", pass: tools.every((t) => rows.some((r) => r.includes(t))), detail: `${rows.length} table rows` },
    { name: "gives prices", pass: (md.match(/[$€£]\s?\d/g) ?? []).length >= tools.length },
    { name: `cites at least ${min_sites} different sites`, pass: hosts.size >= min_sites, detail: [...hosts].join(", ") || "no links" },
    { name: "links to each vendor's own site", pass: vendorLinks.length === tools.length, detail: tools.filter((t) => !vendorLinks.includes(t)).join(", ") || undefined },
  ];
};
export default check;
