import { docxStats } from "../../src/office";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const { facts, min_headings } = ctx.expected as { facts: string[]; min_headings: number };
  const z = await ctx.zip("office_move_memo.docx");
  if (!z?.get("word/document.xml")) return [{ name: "document opens", pass: false, detail: "missing or not a valid docx" }];
  const s = docxStats(z);
  const sections = s.headings.filter((h) => h.level >= 1);
  const text = await ctx.officeText("office_move_memo.docx");
  return [
    { name: "document opens", pass: true },
    { name: `uses Heading styles for at least ${min_headings} sections`, pass: sections.length >= min_headings, detail: sections.map((h) => `H${h.level} ${h.text}`).join(" | ") || "none" },
    { name: "has page numbers", pass: s.hasPageNumbers },
    { name: "no empty paragraphs used as spacing", pass: s.emptyParagraphs <= 1, detail: `${s.emptyParagraphs} empty` },
    { name: "key dates in a table with a header row", pass: s.tables >= 1 && s.tablesWithHeaderRow >= 1, detail: `${s.tables} table(s), ${s.tablesWithHeaderRow} with a header row` },
    { name: "key facts are present", pass: facts.every((f) => text.includes(f)), detail: facts.filter((f) => !text.includes(f)).join(", ") || undefined },
  ];
};
export default check;
