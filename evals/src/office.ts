/**
 * Structural checks on Office files, read straight from their XML (no Python or LibreOffice needed
 * to grade). Mirrors the skills' own check scripts closely enough for pass/fail.
 */

type Zip = Map<string, string>;

const textOf = (xml: string) => xml.replace(/<[^>]+>/g, "");

/** One attribute of an XML tag, in any order. */
const attr = (tag: string, name: string) => new RegExp(`\\s${name.replace(":", "\\:")}="([^"]*)"`).exec(tag)?.[1];

/** Relationship id → target, from a .rels file. */
function relTargets(rels: string) {
  return new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id") ?? "", attr(m[0], "Target") ?? ""]));
}

export interface DocxStats {
  /** Paragraph style ids in order (Title, Heading1, …; "" for none). */
  headings: { level: number; text: string }[];
  /** Empty paragraphs between content (no text, no picture, no page break, no section end). */
  emptyParagraphs: number;
  hasPageNumbers: boolean;
  tables: number;
  tablesWithHeaderRow: number;
}

export function docxStats(z: Zip): DocxStats {
  const xml = z.get("word/document.xml") ?? "";
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? "";
  // Only top-level paragraphs: drop table contents first.
  const top = body.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, "<TABLE/>");
  const paras = [...top.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)].map((m) => m[1] ?? "");
  const headings: DocxStats["headings"] = [];
  let empty = 0;
  for (const p of paras) {
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1]?.toLowerCase() ?? "";
    const level = style === "title" ? 0 : /^heading(\d)$/.exec(style) ? Number(/^heading(\d)$/.exec(style)![1]) : -1;
    const text = textOf(p.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, "")).trim();
    if (level >= 0) headings.push({ level, text });
    const special = /<w:drawing|<w:pict|w:type="page"|<w:sectPr/.test(p);
    if (!text && !special) empty++;
  }
  const footers = [...z.entries()].filter(([n]) => /^word\/(footer|header)\d*\.xml$/.test(n)).map(([, x]) => x).join("");
  const tables = [...body.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((m) => m[1]!);
  return {
    headings,
    emptyParagraphs: empty,
    hasPageNumbers: /PAGE\b/.test(footers),
    tables: tables.length,
    tablesWithHeaderRow: tables.filter((t) => /<w:tblHeader\b/.test(/<w:tr\b[\s\S]*?<\/w:tr>/.exec(t)?.[0] ?? "")).length,
  };
}

export interface XlsxCell {
  sheet: string;
  ref: string;
  formula?: string;
  /** Cached value as text (formula result, or the constant). */
  value?: string;
  /** "n" number, "s" shared string, "str" formula string, "e" error, "b" bool, "inlineStr". */
  type: string;
}

/** Every non-empty cell of every sheet, with formulas and cached values. */
export function xlsxCells(z: Zip): XlsxCell[] {
  const wb = z.get("xl/workbook.xml") ?? "";
  const rels = z.get("xl/_rels/workbook.xml.rels") ?? "";
  const target = relTargets(rels);
  const shared = [...(z.get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));
  const cells: XlsxCell[] = [];
  for (const tag of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const m = [tag[0], attr(tag[0], "name") ?? "", attr(tag[0], "r:id") ?? ""];
    const t = target.get(m[2]!) ?? "";
    const file = t.startsWith("/") ? t.slice(1) : `xl/${t}`;
    const xml = z.get(file) ?? "";
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const inner = c[2] ?? "";
      const ref = attr(attrs, "r") ?? "";
      const type = attr(attrs, "t") ?? "n";
      const f = /<f\b[^>]*?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const value = type === "s" && v !== undefined ? shared[Number(v)] : type === "inlineStr" ? textOf(inner) : v;
      if (!f && (value === undefined || value === "")) continue;
      cells.push({ sheet: m[1]!, ref, type, value, ...(f ? { formula: f[1] ?? "(shared)" } : {}) });
    }
  }
  return cells;
}

export interface SlideInfo {
  index: number;
  title: string;
  words: number;
  hasNotes: boolean;
  hasChart: boolean;
  /** Text boxes whose text is estimated to need more height than the box has (box text, need, room in inches). */
  overflows: { text: string; need: number; room: number }[];
}

const EMU = 914400;

/** Slides in order, with a text-fit estimate (average character width 0.5 em, line height 1.2). */
export function pptxSlides(z: Zip): SlideInfo[] {
  const pres = z.get("ppt/presentation.xml") ?? "";
  const rels = z.get("ppt/_rels/presentation.xml.rels") ?? "";
  const target = relTargets(rels);
  const ids = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => attr(m[0], "r:id") ?? "");
  return ids.map((rid, i) => {
    const file = `ppt/${(target.get(rid) ?? "").replace(/^\/?ppt\//, "")}`;
    const xml = z.get(file) ?? "";
    const srels = z.get(file.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels")) ?? "";
    const notesTarget = /Target="([^"]*notesSlide\d+\.xml)"/.exec(srels)?.[1];
    const notesXml = notesTarget ? z.get(`ppt/${notesTarget.replace(/^(\.\.\/)+/, "")}`) ?? "" : "";
    const notesText = [...notesXml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)].filter((m) => /type="body"/.test(m[1]!)).map((m) => textOf(m[1]!)).join(" ").trim();
    const overflows: SlideInfo["overflows"] = [];
    let words = 0;
    let title = "";
    for (const sp of xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
      const s = sp[1]!;
      const ext = /<a:ext cx="(\d+)" cy="(\d+)"/.exec(s);
      const txBody = /<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(s)?.[1];
      if (!ext || !txBody) continue;
      const w = Number(ext[1]) / EMU;
      const h = Number(ext[2]) / EMU;
      const ins = (k: string, d: number) => Number(new RegExp(`${k}="(\\d+)"`).exec(/<a:bodyPr\b[^>]*>/.exec(txBody)?.[0] ?? "")?.[1] ?? d) / EMU;
      const room = h - ins("tIns", 45720) - ins("bIns", 45720);
      const boxW = w - ins("lIns", 91440) - ins("rIns", 91440);
      const defSz = Number(/<a:defRPr[^>]*?sz="(\d+)"/.exec(txBody)?.[1] ?? 1800) / 100;
      let need = 0;
      let all = "";
      for (const p of txBody.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
        const text = textOf(p[1]!.replace(/<a:pPr[\s\S]*?(\/>|<\/a:pPr>)/, ""));
        const sz = Number(/<a:rPr[^>]*?sz="(\d+)"/.exec(p[1]!)?.[1] ?? 0) / 100 || defSz;
        const perLine = Math.max(1, Math.floor((Math.max(boxW - 0.25, 0.3) * 72) / (sz * 0.5)));
        need += Math.max(1, Math.ceil(text.length / perLine)) * ((sz * 1.2) / 72);
        all += `${text}\n`;
      }
      const trimmed = all.trim();
      if (!trimmed) continue;
      if (/type="sldNum"/.test(s)) continue;
      if (!title && /<p:ph\b[^>]*type="(title|ctrTitle)"/.test(s)) title = trimmed;
      words += trimmed.split(/\s+/).length;
      if (need > room * 1.15) overflows.push({ text: trimmed.slice(0, 60), need: +need.toFixed(2), room: +room.toFixed(2) });
    }
    if (!title) title = textOf(/<p:sp>[\s\S]*?<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(xml)?.[1] ?? "").trim().slice(0, 80);
    return { index: i + 1, title, words, hasNotes: notesText.replace(/\d+/g, "").trim().length > 0, hasChart: /<c:chart\b/.test(xml) || /relationships\/chart"/.test(srels), overflows };
  });
}
