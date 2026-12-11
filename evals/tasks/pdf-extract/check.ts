import type { CheckFn } from "../../src/types";

type Item = { description: string; quantity: number; unit_price: number; total: number };

const check: CheckFn = async (ctx) => {
  const { rows: n, grand_total, items } = ctx.expected as { rows: number; grand_total: number; items: Item[] };
  const rows = await ctx.csv("line_items.csv");
  if (!rows) return [{ name: "CSV parses", pass: false, detail: "missing or invalid" }];
  const cols = Object.keys(rows[0] ?? {});
  const num = (s?: string) => Number(s);
  const allNumeric = rows.every((r) => ["quantity", "unit_price", "total"].every((c) => Number.isFinite(num(r[c])) && r[c] !== ""));
  const sum = rows.reduce((s, r) => s + num(r.total), 0);
  const matched = items.filter((it) => rows.some((r) => r.description === it.description && num(r.quantity) === it.quantity && Math.abs(num(r.total) - it.total) < 0.01));
  return [
    { name: "CSV parses", pass: true },
    { name: "has the required columns", pass: ["description", "quantity", "unit_price", "total"].every((c) => cols.includes(c)), detail: cols.join(",") },
    { name: `${n} line items, no total row`, pass: rows.length === n, detail: `${rows.length} rows` },
    { name: "numeric columns are plain numbers", pass: allNumeric },
    { name: "totals add up to the invoice", pass: Math.abs(sum - grand_total) < 0.01, detail: `sum ${sum.toFixed(2)}, expected ${grand_total}` },
    { name: "every item extracted exactly", pass: matched.length === items.length, detail: `${matched.length}/${items.length}` },
  ];
};
export default check;
