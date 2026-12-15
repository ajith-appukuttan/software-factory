/**
 * Slide layouts for clean 16:9 decks, on top of pptxgenjs.
 *
 *   const sf = require(process.env.SF_SKILLS + "/pptx/scripts/layouts.js");
 *   const deck = sf.deck({ title: "Q3 review" });
 *   sf.titleSlide(deck, { title: "Q3 review", subtitle: "Sales team · October 2026" });
 *   sf.bulletsSlide(deck, { title: "Revenue grew 18% on two new markets", bullets: ["…"], notes: "…" });
 *   sf.chartSlide(deck, { title: "Germany drove most of the growth", type: "bar", labels: [...], series: [{ name: "Revenue", values: [...] }] });
 *   await sf.save(deck, "outputs/q3_review.pptx");
 *
 * Layouts: titleSlide, sectionSlide, bulletsSlide, twoColumnSlide, chartSlide, bigNumberSlide,
 * tableSlide, imageSlide. Every one takes `notes` (speaker notes). Titles should state the point.
 * Each layout warns (console.warn) when content is too long to fit; shorten it rather than ignore it.
 * `sf.PptxGenJS` is the library itself, for anything else.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const PptxGenJS = require("pptxgenjs");

const W = 13.333;
const H = 7.5;
const M = 0.6; // side margin, inches
const DEFAULT_THEME = { font: "Calibri", ink: "1F2933", muted: "5B6773", accent: "2F4A66", light: "E8EDF2", palette: ["2F4A66", "D08C3C", "5E8C61", "8A6FB0", "B5484B", "3E8EA6"] };

/** Rough check that text fits a box: average character width ~0.5 em, line height 1.2. */
function fits(text, fontPt, boxW, boxH) {
  const charsPerLine = Math.max(1, Math.floor((boxW * 72) / (fontPt * 0.5)));
  const lines = String(text).split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / charsPerLine)), 0);
  return lines * fontPt * 1.2 <= boxH * 72;
}

function warn(slideNo, msg) {
  console.warn(`slide ${slideNo}: ${msg}`);
}

/** A new 16:9 deck. opts: { title, author, theme: { font, ink, muted, accent, light, palette } } */
function deck(opts = {}) {
  const p = new PptxGenJS();
  p.layout = "LAYOUT_WIDE";
  p.title = opts.title || "";
  p.author = opts.author || "Software Factory";
  p.sf = { theme: { ...DEFAULT_THEME, ...(opts.theme || {}) }, count: 0 };
  return p;
}

function newSlide(d, opts, { number = true } = {}) {
  const t = d.sf.theme;
  const s = d.addSlide();
  d.sf.count += 1;
  s.background = { color: "FFFFFF" };
  if (number) s.slideNumber = { x: W - M - 0.6, y: H - 0.45, w: 0.6, h: 0.3, fontFace: t.font, fontSize: 10, color: t.muted, align: "right" };
  if (opts.notes) s.addNotes(opts.notes);
  return s;
}

function addTitle(d, s, title) {
  const t = d.sf.theme;
  if (!fits(title, 28, W - 2 * M, 1.0)) warn(d.sf.count, `title is long for one or two lines: "${title}"`);
  s.addText(title, { x: M, y: 0.35, w: W - 2 * M, h: 1.0, fontFace: t.font, fontSize: 28, bold: true, color: t.ink, valign: "bottom", margin: 0 });
  s.addShape("line", { x: M, y: 1.45, w: 1.2, h: 0, line: { color: t.accent, width: 2.5 } });
}

function bulletRuns(t, items, size) {
  return items.flatMap((item) => {
    const [text, subs] = Array.isArray(item) ? item : [item, []];
    return [
      { text, options: { bullet: { indent: 18 }, fontSize: size, color: t.ink, paraSpaceAfter: 8, breakLine: true } },
      ...subs.map((sub) => ({ text: sub, options: { bullet: { indent: 18 }, indentLevel: 1, fontSize: size - 3, color: t.muted, paraSpaceAfter: 6, breakLine: true } })),
    ];
  });
}

const flatText = (items) => items.map((i) => (Array.isArray(i) ? [i[0], ...(i[1] || [])].join("\n") : i)).join("\n");

/** Opening slide: title, subtitle, accent band. */
function titleSlide(d, { title, subtitle, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes }, { number: false });
  s.addShape("rect", { x: 0, y: 0, w: 0.35, h: H, fill: { color: t.accent }, line: { color: t.accent } });
  s.addText(title, { x: 1.1, y: 2.3, w: W - 2.2, h: 1.6, fontFace: t.font, fontSize: 40, bold: true, color: t.ink, valign: "bottom", margin: 0 });
  if (subtitle) s.addText(subtitle, { x: 1.1, y: 4.05, w: W - 2.2, h: 0.8, fontFace: t.font, fontSize: 20, color: t.muted, valign: "top", margin: 0 });
  if (!fits(title, 40, W - 2.2, 1.6)) warn(d.sf.count, "title too long for the title slide");
  return s;
}

/** A divider between parts of the deck. */
function sectionSlide(d, { title, kicker, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  s.background = { color: t.accent };
  if (kicker) s.addText(kicker, { x: 1.1, y: 2.4, w: W - 2.2, h: 0.5, fontFace: t.font, fontSize: 16, color: "D9E2EC", margin: 0 });
  s.addText(title, { x: 1.1, y: 2.9, w: W - 2.2, h: 1.5, fontFace: t.font, fontSize: 36, bold: true, color: "FFFFFF", valign: "top", margin: 0 });
  return s;
}

/** Headline plus up to ~6 bullets. bullets: strings, or [text, [sub-bullets]]. */
function bulletsSlide(d, { title, bullets, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  addTitle(d, s, title);
  const lines = bullets.reduce((n, b) => n + 1 + (Array.isArray(b) ? (b[1] || []).length : 0), 0);
  if (lines > 6) warn(d.sf.count, `${lines} bullet lines; keep it to 6 (move detail to the notes or another slide)`);
  const size = lines > 5 ? 18 : 20;
  if (!fits(flatText(bullets), size, W - 2 * M - 0.4, H - 2.9)) warn(d.sf.count, "bullets overflow the slide; shorten them");
  s.addText(bulletRuns(t, bullets, size), { x: M, y: 1.8, w: W - 2 * M, h: H - 2.6, fontFace: t.font, valign: "top", margin: 0 });
  return s;
}

/** Two columns, each { heading, bullets } (or { text }). Good for before/after, options, pros/cons. */
function twoColumnSlide(d, { title, left, right, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  addTitle(d, s, title);
  const colW = (W - 2 * M - 0.6) / 2;
  [left, right].forEach((col, i) => {
    const x = M + i * (colW + 0.6);
    s.addShape("rect", { x, y: 1.8, w: colW, h: 0.06, fill: { color: i === 0 ? t.accent : t.palette[1] }, line: { color: i === 0 ? t.accent : t.palette[1] } });
    if (col.heading) s.addText(col.heading, { x, y: 1.95, w: colW, h: 0.55, fontFace: t.font, fontSize: 20, bold: true, color: t.ink, margin: 0 });
    const body = col.bullets ? bulletRuns(t, col.bullets, 18) : [{ text: col.text || "", options: { fontSize: 18, color: t.ink } }];
    const raw = col.bullets ? flatText(col.bullets) : col.text || "";
    if (!fits(raw, 18, colW - 0.3, H - 3.4)) warn(d.sf.count, `${i === 0 ? "left" : "right"} column overflows`);
    s.addText(body, { x, y: 2.6, w: colW, h: H - 3.3, fontFace: t.font, valign: "top", margin: 0 });
  });
  return s;
}

/**
 * A native, editable chart. type: "bar" | "column" | "line" | "pie" | "doughnut" | "area".
 * labels: category names; series: [{ name, values }]. takeaway: optional line under the chart.
 * format: number format for value labels/axis, e.g. '$#,##0' or '0%'.
 */
function chartSlide(d, { title, type = "column", labels, series, takeaway, format, notes, showValues }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  addTitle(d, s, title);
  const kind = { bar: "bar", column: "bar", line: "line", pie: "pie", doughnut: "doughnut", area: "area" }[type];
  if (!kind) throw new Error(`unknown chart type ${type}`);
  const data = series.map((ser) => ({ name: ser.name, labels, values: ser.values }));
  const pie = kind === "pie" || kind === "doughnut";
  const h = takeaway ? H - 3.2 : H - 2.6;
  s.addChart(kind, data, {
    x: M, y: 1.8, w: W - 2 * M, h,
    barDir: type === "bar" ? "bar" : "col",
    // One series = one colour (different colours per bar would suggest different things); pies need the palette.
    chartColors: pie || series.length > 1 ? t.palette : [t.accent],
    catAxisLabelFontFace: t.font, valAxisLabelFontFace: t.font, catAxisLabelFontSize: 14, valAxisLabelFontSize: 12,
    catAxisLabelColor: t.muted, valAxisLabelColor: t.muted,
    valGridLine: { color: "E5E9EE", size: 1 }, catGridLine: { style: "none" },
    valAxisLabelFormatCode: format, dataLabelFormatCode: format,
    showLegend: series.length > 1 || pie, legendPos: pie ? "r" : "t", legendFontFace: t.font, legendFontSize: 14,
    showValue: showValues ?? (!pie && labels.length <= 8 && series.length === 1), dataLabelFontSize: 12, dataLabelColor: t.ink,
    showPercent: pie, lineSize: 3, lineDataSymbolSize: 8,
  });
  if (takeaway) s.addText(takeaway, { x: M, y: H - 1.25, w: W - 2 * M, h: 0.6, fontFace: t.font, fontSize: 18, color: t.ink, italic: true, margin: 0 });
  return s;
}

/** One number that matters, with its label and context. number: "$4.2M", "38%", "12 days". */
function bigNumberSlide(d, { title, number, label, context, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  if (title) addTitle(d, s, title);
  s.addText(number, { x: M, y: 2.0, w: W - 2 * M, h: 2.1, fontFace: t.font, fontSize: 96, bold: true, color: t.accent, align: "center", valign: "middle", margin: 0 });
  if (label) s.addText(label, { x: M, y: 4.15, w: W - 2 * M, h: 0.7, fontFace: t.font, fontSize: 24, color: t.ink, align: "center", margin: 0 });
  if (context) s.addText(context, { x: 2, y: 4.95, w: W - 4, h: 1.2, fontFace: t.font, fontSize: 16, color: t.muted, align: "center", valign: "top", margin: 0 });
  return s;
}

/** A small table (≤ 7 rows, ≤ 5 columns reads well). rows[0] is the header. align: per column. */
function tableSlide(d, { title, rows, align = [], notes, colW }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  addTitle(d, s, title);
  if (rows.length > 8) warn(d.sf.count, `${rows.length - 1} table rows; more than 7 is hard to read on a slide`);
  const cols = rows[0].length;
  const body = rows.map((row, r) => row.map((cell, c) => ({
    text: String(cell ?? ""),
    options: { bold: r === 0, fill: { color: r === 0 ? t.light : "FFFFFF" }, color: t.ink, align: align[c] || "left", fontFace: t.font, fontSize: rows.length > 6 ? 14 : 16, border: { type: "solid", color: "C9D2DC", pt: 0.75 }, margin: 0.08 },
  })));
  s.addTable(body, { x: M, y: 1.85, w: W - 2 * M, colW: colW || Array(cols).fill((W - 2 * M) / cols), autoPage: false });
  return s;
}

/** A picture (chart image, screenshot, photo) with an optional caption. Keeps its aspect ratio. */
function imageSlide(d, { title, image, caption, notes }) {
  const t = d.sf.theme;
  const s = newSlide(d, { notes });
  if (title) addTitle(d, s, title);
  const top = title ? 1.8 : 0.5;
  const maxH = H - top - (caption ? 1.2 : 0.7);
  s.addImage({ path: path.resolve(image), x: M, y: top, w: W - 2 * M, h: maxH, sizing: { type: "contain", w: W - 2 * M, h: maxH } });
  if (caption) s.addText(caption, { x: M, y: H - 1.1, w: W - 2 * M, h: 0.5, fontFace: t.font, fontSize: 14, color: t.muted, align: "center", margin: 0 });
  return s;
}

/** Writes the deck, creating the folder if needed. */
async function save(d, file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  await d.writeFile({ fileName: file });
  return file;
}

module.exports = { PptxGenJS, deck, titleSlide, sectionSlide, bulletsSlide, twoColumnSlide, chartSlide, bigNumberSlide, tableSlide, imageSlide, save, W, H };
