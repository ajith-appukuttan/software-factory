import { copyFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { grade } from "./grade";
import { docxStats, pptxSlides, xlsxCells } from "./office";
import { loadTasks } from "./tasks";

const zip = (files: Record<string, string>) => new Map(Object.entries(files));
const W = (body: string) => `<w:document><w:body>${body}<w:sectPr/></w:body></w:document>`;
const P = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;

describe("docx structure", () => {
  it("finds headings, empty spacing paragraphs, header rows and page numbers", () => {
    const good = docxStats(zip({
      "word/document.xml": W(P("Memo", "Title") + P("What changes", "Heading1") + P("Text") + `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
        `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>${P("Date")}</w:tc></w:tr></w:tbl>` + P("Dates", "Heading2")),
      "word/footer1.xml": `<w:ftr><w:fldSimple w:instr="PAGE"/></w:ftr>`,
    }));
    expect(good).toMatchObject({ emptyParagraphs: 0, hasPageNumbers: true, tables: 1, tablesWithHeaderRow: 1 });
    expect(good.headings).toEqual([{ level: 0, text: "Memo" }, { level: 1, text: "What changes" }, { level: 2, text: "Dates" }]);

    const bad = docxStats(zip({ "word/document.xml": W(P("Memo") + "<w:p/><w:p></w:p>" + P("Text") + `<w:tbl><w:tr><w:tc>${P("x")}</w:tc></w:tr></w:tbl>`) }));
    expect(bad).toMatchObject({ emptyParagraphs: 2, hasPageNumbers: false, tables: 1, tablesWithHeaderRow: 0, headings: [] });
  });
});

describe("xlsx cells", () => {
  it("reads formulas, cached values, errors and shared strings, whatever the attribute order", () => {
    const cells = xlsxCells(zip({
      "xl/workbook.xml": `<workbook><sheets><sheet r:id="rId1" name="Budget" sheetId="1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Target="/xl/worksheets/sheet1.xml" Id="rId1"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>Travel</t></si></sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1800</v></c>` +
        `<c r="C1"><f>SUM(B1:B1)</f><v>1800</v></c><c r="D1" t="e"><f>B1/0</f><v>#DIV/0!</v></c><c r="E1"><f>B1*2</f></c><c r="F1" s="1"/></row></sheetData></worksheet>`,
    }));
    expect(cells).toEqual([
      { sheet: "Budget", ref: "A1", type: "s", value: "Travel" },
      { sheet: "Budget", ref: "B1", type: "n", value: "1800" },
      { sheet: "Budget", ref: "C1", type: "n", value: "1800", formula: "SUM(B1:B1)" },
      { sheet: "Budget", ref: "D1", type: "e", value: "#DIV/0!", formula: "B1/0" },
      { sheet: "Budget", ref: "E1", type: "n", value: undefined, formula: "B1*2" },
    ]);
  });
});

describe("pptx slides", () => {
  const sp = (text: string, cx: number, cy: number, sz = 2000, extra = "") =>
    `<p:sp><p:nvSpPr><p:nvPr>${extra}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="${sz}"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const deck = (slide: string, notes = "") => zip({
    "ppt/presentation.xml": `<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld>${slide}</p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": notes ? `<Relationships><Relationship Id="r1" Target="../notesSlides/notesSlide1.xml"/></Relationships>` : "<Relationships/>",
    ...(notes ? { "ppt/notesSlides/notesSlide1.xml": `<p:notes><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${notes}</a:t></a:r></a:p></p:txBody></p:sp></p:notes>` } : {}),
  });

  it("flags text that can't fit its box, and reads notes", () => {
    const [ok] = pptxSlides(deck(sp("Short headline", 10 * 914400, 914400), "Say this"));
    expect(ok).toMatchObject({ index: 1, overflows: [], hasNotes: true, hasChart: false });
    const [over] = pptxSlides(deck(sp("word ".repeat(200), 4 * 914400, 914400)));
    expect(over!.overflows).toHaveLength(1);
    expect(over!.hasNotes).toBe(false);
  });
});

describe("document eval checks fail on poor work", { timeout: 30_000 }, () => {
  it("pdf-form: the blank form isn't a filled one", async () => {
    const [task] = await loadTasks(["pdf-form"]);
    const out = await mkdtemp(path.join(os.tmpdir(), "sf-eval-form-"));
    await copyFile(path.join(task!.dir, "inputs/leave_form.pdf"), path.join(out, "leave_form_filled.pdf"));
    const res = await grade(task!, { outputsDir: out, uploadsDir: path.join(task!.dir, "inputs"), snapshotDir: () => out });
    expect(res.find((c) => c.name === "form is still editable")!.pass).toBe(true);
    expect(res.find((c) => c.name === "text fields filled correctly")!.pass).toBe(false);
    expect(res.find((c) => c.name === "checkboxes set correctly")!.pass).toBe(false);
  });

  it("xlsx-budget: a workbook of pasted totals fails the formula check", async () => {
    const [task] = await loadTasks(["xlsx-budget"]);
    const JSZip = (await import("jszip")).default;
    const z = new JSZip();
    z.file("xl/workbook.xml", `<workbook><sheets><sheet name="Budget" r:id="rId1"/></sheets></workbook>`);
    z.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
    z.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Total</t></is></c><c r="B1"><v>347650</v></c><c r="C1"><v>-650</v></c></row></sheetData></worksheet>`);
    const out = await mkdtemp(path.join(os.tmpdir(), "sf-eval-xlsx-"));
    await (await import("node:fs/promises")).writeFile(path.join(out, "team_budget.xlsx"), await z.generateAsync({ type: "nodebuffer" }));
    const res = await grade(task!, { outputsDir: out, uploadsDir: path.join(task!.dir, "inputs"), snapshotDir: () => out });
    expect(res.find((c) => c.name.includes("derived cells are formulas"))!.pass).toBe(false);
    expect(res.find((c) => c.name === "grand total is right and calculated")!.pass).toBe(false);
  });
});
