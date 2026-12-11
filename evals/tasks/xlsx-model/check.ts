import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const minFormulas = Number(ctx.expected.min_formula_cells);
  const z = await ctx.zip("revenue_model.xlsx");
  if (!z) return [{ name: "workbook opens", pass: false, detail: "missing or not a valid xlsx" }];

  const workbook = z.get("xl/workbook.xml") ?? "";
  const sheetNames = [...workbook.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]!);
  const sheets = [...z.entries()].filter(([n]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).map(([, xml]) => xml);
  const formulas = sheets.flatMap((xml) => [...xml.matchAll(/<f\b[^>]*>([^<]*)<\/f>/g)].map((m) => m[1]!));
  const sharedFormulaCells = sheets.reduce((s, xml) => s + (xml.match(/<f\b[^>]*t="shared"[^>]*\/>/g)?.length ?? 0), 0);
  const formulaCount = formulas.length + sharedFormulaCells;

  return [
    { name: "workbook opens", pass: true },
    { name: "has Assumptions and Model sheets", pass: ["Assumptions", "Model"].every((s) => sheetNames.includes(s)), detail: sheetNames.join(", ") },
    { name: `at least ${minFormulas} formula cells`, pass: formulaCount >= minFormulas, detail: `${formulaCount} formulas` },
    { name: "formulas refer to Assumptions", pass: formulas.some((f) => /Assumptions!/i.test(f)) },
    { name: "has a SUM total", pass: formulas.some((f) => /SUM\(/i.test(f)) },
    { name: "no broken references", pass: !formulas.some((f) => /#REF!/.test(f)) },
  ];
};
export default check;
