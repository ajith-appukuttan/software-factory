import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const { facts, required_sections, min_h2 } = ctx.expected as { facts: string[]; required_sections: string[]; min_h2: number };
  const z = await ctx.zip("project_update.docx");
  const xml = z?.get("word/document.xml");
  if (!xml) return [{ name: "document opens", pass: false, detail: "missing or not a valid docx" }];

  const styles = [...xml.matchAll(/<w:pStyle w:val="([^"]+)"\/>/g)].map((m) => m[1]!.toLowerCase());
  const h1 = styles.filter((s) => s === "heading1" || s === "title").length;
  const h2 = styles.filter((s) => s === "heading2").length;
  const text = await ctx.officeText("project_update.docx");
  const headingTexts = [...xml.matchAll(/<w:p\b[^>]*>(?:(?!<\/w:p>).)*?<w:pStyle w:val="Heading2"\/>(.*?)<\/w:p>/gs)]
    .map((m) => m[1]!.replace(/<[^>]+>/g, "").toLowerCase());

  return [
    { name: "document opens", pass: true },
    { name: "has a title (Heading 1 or Title style)", pass: h1 >= 1 },
    { name: `at least ${min_h2} section headings (Heading 2)`, pass: h2 >= min_h2, detail: `${h2} found` },
    { name: "has Risks and Next steps sections", pass: required_sections.every((s) => headingTexts.some((h) => h.includes(s))), detail: headingTexts.join(" | ") },
    { name: "risks are in a table", pass: /<w:tbl>/.test(xml) },
    { name: "key facts are present", pass: facts.every((f) => text.includes(f)), detail: facts.filter((f) => !text.includes(f)).join(", ") || undefined },
  ];
};
export default check;
