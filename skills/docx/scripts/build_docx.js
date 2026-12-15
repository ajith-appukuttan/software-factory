/**
 * Helpers for building good-looking Word documents with the `docx` library.
 *
 *   const sf = require(process.env.SF_SKILLS + "/docx/scripts/build_docx.js");
 *   const doc = sf.document({
 *     title: "Project Atlas: weekly update",
 *     children: [
 *       sf.heading("Summary", 1),
 *       sf.para("Launch is **on track** for 3 March."),
 *       sf.bullets(["Design review done", "Pricing agreed"]),
 *       sf.table([["Risk", "Mitigation"], ["Vendor delay", "Second supplier"]]),
 *     ],
 *   });
 *   await sf.save(doc, "outputs/update.docx");
 *
 * Everything uses real Word styles (Title, Heading 1-3, List Bullet numbering, a header row on
 * tables), so the navigation pane, a table of contents and restyling all work.
 * `sf.docx` is the whole `docx` library, for anything the helpers don't cover.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const docx = require("docx");

const {
  AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, ImageRun, LevelFormat, PageBreak,
  PageNumber, Packer, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableOfContents, TableRow,
  TextRun, WidthType, ExternalHyperlink, LineRuleType,
} = docx;

const FONT = "Calibri";
const INK = "1F2933";
const ACCENT = "2F4A66";
const RULE = "C9D2DC";
const HEADER_FILL = "E8EDF2";

const PAGE = {
  A4: { width: 11906, height: 16838 },
  Letter: { width: 12240, height: 15840 },
};
const MARGIN = 1440; // 1 inch, in twentieths of a point

/** Text with **bold**, *italic* and [links](https://…) turned into runs. Plain strings are fine too. */
function runs(text, base = {}) {
  if (Array.isArray(text)) return text;
  const out = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m;
  const s = String(text);
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(new TextRun({ text: s.slice(last, m.index), ...base }));
    if (m[2] !== undefined) out.push(new TextRun({ text: m[2], bold: true, ...base }));
    else if (m[3] !== undefined) out.push(new TextRun({ text: m[3], italics: true, ...base }));
    else out.push(new ExternalHyperlink({ link: m[5], children: [new TextRun({ text: m[4], style: "Hyperlink", ...base })] }));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(new TextRun({ text: s.slice(last), ...base }));
  return out;
}

/** The document's title (Title style). Use once, at the top. */
function title(text) {
  return new Paragraph({ heading: HeadingLevel.TITLE, children: runs(text) });
}

/** A smaller line under the title (date, author, audience). */
function subtitle(text) {
  return new Paragraph({ style: "Subtitle", children: runs(text) });
}

/** A section heading. level 1, 2 or 3 → Heading 1/2/3. */
function heading(text, level = 1) {
  const h = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 }[level];
  if (!h) throw new Error("heading level must be 1, 2 or 3");
  return new Paragraph({ heading: h, children: runs(text) });
}

/** A body paragraph. opts: { align: "left"|"center"|"right"|"justify", keepNext, size (pt) } */
function para(text, opts = {}) {
  const align = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED }[opts.align || "left"];
  return new Paragraph({
    alignment: align,
    keepNext: !!opts.keepNext,
    children: runs(text, opts.size ? { size: opts.size * 2 } : {}),
  });
}

/**
 * A bulleted or numbered list. items: strings, or [text, [sub-items]] pairs for one level of nesting.
 * Returns an array; spread it into children: ...sf.bullets([...]).
 */
function bullets(items, opts = {}) {
  const reference = opts.numbered ? "sf-numbers" : "sf-bullets";
  const out = [];
  const add = (item, level) => {
    if (Array.isArray(item)) {
      out.push(new Paragraph({ numbering: { reference, level }, children: runs(item[0]) }));
      for (const sub of item[1] || []) add(sub, level + 1);
    } else {
      out.push(new Paragraph({ numbering: { reference, level }, children: runs(item) }));
    }
  };
  for (const item of items) add(item, 0);
  return out;
}

/** A numbered list. Same as bullets(items, { numbered: true }). */
function numbered(items) {
  return bullets(items, { numbered: true });
}

/**
 * A table. rows: arrays of cell text (the first row is the header unless header: false).
 * opts: { header: true, widths: [percent, …], align: ["left", "right", …], pageSize: "A4"|"Letter" }
 * Numbers read best right-aligned: pass align for numeric columns.
 */
function table(rows, opts = {}) {
  if (!rows.length) throw new Error("table needs at least one row");
  const cols = Math.max(...rows.map((r) => r.length));
  const header = opts.header !== false;
  const content = PAGE[opts.pageSize || "A4"].width - 2 * MARGIN;
  const pct = opts.widths || Array(cols).fill(100 / cols);
  const total = pct.reduce((a, b) => a + b, 0);
  const widths = pct.map((p) => Math.round((p / total) * content));
  const aligns = (opts.align || []).map((a) => ({ right: AlignmentType.RIGHT, center: AlignmentType.CENTER })[a] || AlignmentType.LEFT);
  const border = { style: BorderStyle.SINGLE, size: 4, color: RULE };
  const borders = { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border };

  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: content, type: WidthType.DXA },
    columnWidths: widths,
    borders,
    rows: rows.map((row, r) => {
      const isHeader = header && r === 0;
      return new TableRow({
        tableHeader: isHeader,
        cantSplit: true,
        children: Array.from({ length: cols }, (_, c) =>
          new TableCell({
            width: { size: widths[c], type: WidthType.DXA },
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            shading: isHeader ? { type: ShadingType.CLEAR, color: "auto", fill: HEADER_FILL } : undefined,
            children: [
              new Paragraph({
                alignment: aligns[c] || AlignmentType.LEFT,
                spacing: { before: 0, after: 0 },
                children: runs(row[c] == null ? "" : String(row[c]), isHeader ? { bold: true } : {}),
              }),
            ],
          })
        ),
      });
    }),
  });
}

/** Width and height in pixels of a PNG or JPEG, read from its header. */
function imageSize(buf) {
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), type: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    for (let i = 2; i < buf.length; ) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), type: "jpg" };
      }
      i += 2 + len;
    }
  }
  throw new Error("image must be PNG or JPEG");
}

/** An image (PNG or JPEG) scaled to widthInches (default: full text width), with an optional caption. */
function image(file, opts = {}) {
  const data = fs.readFileSync(file);
  const size = imageSize(data);
  const maxIn = (PAGE[opts.pageSize || "A4"].width - 2 * MARGIN) / 1440;
  const wIn = Math.min(opts.widthInches || maxIn, maxIn);
  const width = Math.round(wIn * 96);
  const height = Math.round((width * size.height) / size.width);
  const out = [new Paragraph({ alignment: AlignmentType.CENTER, keepNext: !!opts.caption, children: [new ImageRun({ type: size.type, data, transformation: { width, height } })] })];
  if (opts.caption) out.push(new Paragraph({ style: "Caption", alignment: AlignmentType.CENTER, children: runs(opts.caption) }));
  return out;
}

/** Starts a new page. Use instead of empty paragraphs. */
function pageBreak() {
  return new Paragraph({ children: [new PageBreak()] });
}

/** A table of contents built from the headings. Word fills it in when the file is opened (it asks to update fields). */
function toc(label = "Contents") {
  return [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(label)] }), new TableOfContents(label, { hyperlink: true, headingStyleRange: "1-3" })];
}

const flat = (children) => children.flat(Infinity).filter(Boolean);

/**
 * The document. opts:
 *   title, subtitle      put at the top (Title and Subtitle styles); also the file's title property
 *   children             paragraphs, tables, lists (arrays are flattened)
 *   pageSize             "A4" (default) or "Letter"
 *   header               short text at the top of every page except the first
 *   author               the file's author property
 *   pageNumbers          default true: "Page N of M" in the footer
 */
function document(opts) {
  const size = PAGE[opts.pageSize || "A4"];
  if (!size) throw new Error('pageSize must be "A4" or "Letter"');
  const top = [];
  if (opts.title) top.push(title(opts.title));
  if (opts.subtitle) top.push(subtitle(opts.subtitle));
  const small = { font: FONT, size: 18, color: "5B6773" };
  const footer = opts.pageNumbers === false ? undefined : new Footer({
    children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [
      new TextRun({ ...small, children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES] }),
    ] })],
  });
  const header = opts.header ? new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ ...small, text: opts.header })] })] }) : undefined;

  return new Document({
    title: opts.title,
    creator: opts.author || "Software Factory",
    features: { updateFields: flat(opts.children).some((c) => c instanceof TableOfContents) },
    styles: {
      default: {
        document: { run: { font: FONT, size: 22, color: INK }, paragraph: { spacing: { after: 120, line: 276, lineRule: LineRuleType.AUTO } } },
        heading1: { run: { font: FONT, size: 32, bold: true, color: ACCENT }, paragraph: { spacing: { before: 360, after: 120 }, keepNext: true, keepLines: true } },
        heading2: { run: { font: FONT, size: 26, bold: true, color: ACCENT }, paragraph: { spacing: { before: 240, after: 80 }, keepNext: true, keepLines: true } },
        heading3: { run: { font: FONT, size: 23, bold: true, color: INK }, paragraph: { spacing: { before: 200, after: 60 }, keepNext: true, keepLines: true } },
        title: { run: { font: FONT, size: 48, bold: true, color: INK }, paragraph: { spacing: { after: 80 } } },
        hyperlink: { run: { color: ACCENT, underline: { type: "single", color: ACCENT } } },
      },
      paragraphStyles: [
        { id: "Subtitle", name: "Subtitle", basedOn: "Normal", next: "Normal", quickFormat: true, run: { size: 24, color: "5B6773" }, paragraph: { spacing: { after: 320 } } },
        { id: "Caption", name: "Caption", basedOn: "Normal", next: "Normal", quickFormat: true, run: { size: 18, italics: true, color: "5B6773" }, paragraph: { spacing: { before: 60, after: 200 } } },
      ],
    },
    numbering: {
      config: [
        { reference: "sf-bullets", levels: [0, 1, 2].map((level) => ({ level, format: LevelFormat.BULLET, text: ["•", "–", "•"][level], alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 260 } } } })) },
        { reference: "sf-numbers", levels: [0, 1, 2].map((level) => ({ level, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level], text: `%${level + 1}.`, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 300 } } } })) },
      ],
    },
    sections: [{
      properties: { titlePage: !!opts.header, page: { size: { width: size.width, height: size.height }, margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN, header: 708, footer: 708 } } },
      headers: header ? { default: header, first: new Header({ children: [new Paragraph("")] }) } : undefined,
      footers: footer ? { default: footer, ...(opts.header ? { first: footer } : {}) } : undefined,
      children: [...top, ...flat(opts.children || [])],
    }],
  });
}

/** Writes the document, creating the folder if needed. */
async function save(doc, file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
  return file;
}

module.exports = { docx, document, title, subtitle, heading, para, bullets, numbered, table, image, pageBreak, toc, save, runs };
