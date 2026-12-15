import { readFile } from "node:fs/promises";
import path from "node:path";
import { xlsxCells } from "../../src/office";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const exp = ctx.expected as { grand_total: number; budget_total: number; categories: string[]; min_formula_share: number };
  const z = await ctx.zip("team_budget.xlsx");
  if (!z?.get("xl/workbook.xml")) return [{ name: "workbook opens", pass: false, detail: "missing or not a valid xlsx" }];
  const cells = xlsxCells(z);
  // Numbers from the input CSV may be typed in; any other typed-in number is a pasted result.
  const source = await readFile(path.join(ctx.uploadsDir, "team_costs.csv"), "utf8");
  const csv = new Set(source.split(/[\n,]/).map((x) => Number(x.trim())).filter(Number.isFinite));
  const formulas = cells.filter((c) => c.formula);
  const numbers = cells.filter((c) => !c.formula && c.type === "n" && c.value !== undefined);
  const pasted = numbers.filter((c) => !csv.has(Number(c.value)));
  const share = formulas.length / Math.max(1, formulas.length + pasted.length);
  const errors = formulas.filter((c) => c.type === "e");
  const stored = formulas.filter((c) => c.value !== undefined).length;
  const text = cells.map((c) => c.value ?? "").join(" ");
  const hasValue = (n: number) => cells.some((c) => c.formula && Math.abs(Number(c.value) - n) < 0.5);
  return [
    { name: "workbook opens", pass: true },
    { name: "lists every category", pass: exp.categories.every((c) => text.includes(c)), detail: exp.categories.filter((c) => !text.includes(c)).join(", ") || undefined },
    { name: `at least ${exp.min_formula_share * 100}% of derived cells are formulas`, pass: formulas.length > 0 && share >= exp.min_formula_share, detail: `${formulas.length} formulas, ${pasted.length} typed-in numbers not from the CSV (${pasted.slice(0, 5).map((c) => `${c.sheet}!${c.ref}`).join(", ")})` },
    { name: "formula results stored (recalculated)", pass: formulas.length > 0 && stored / formulas.length >= 0.9, detail: `${stored}/${formulas.length}` },
    { name: "no error values", pass: errors.length === 0, detail: errors.map((c) => `${c.sheet}!${c.ref} ${c.value}`).join(", ") || undefined },
    { name: "grand total is right and calculated", pass: hasValue(exp.grand_total), detail: `expected ${exp.grand_total}` },
    { name: "variance against budget is calculated", pass: hasValue(exp.budget_total - exp.grand_total) || hasValue(exp.grand_total - exp.budget_total), detail: `expected ±${Math.abs(exp.budget_total - exp.grand_total)}` },
  ];
};
export default check;
