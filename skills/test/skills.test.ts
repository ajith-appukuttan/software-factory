/**
 * Smoke tests for the skills: each SKILL.md's main example runs as written, the result passes the
 * skill's own checker, and render_check.sh turns it into PNGs. Needs Python with requirements.txt,
 * LibreOffice and poppler (the sandbox image has them; CI runs this inside it). Skipped where missing.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// SF_SKILLS_ROOT tests another copy, e.g. the sandbox image's /skills (CI runs this inside the image).
const ROOT = process.env.SF_SKILLS_ROOT ?? path.resolve(__dirname, "..");
const has = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const ready =
  has("soffice", ["--version"]) && has("pdftoppm", ["-v"]) &&
  has("python3", ["-c", "import openpyxl, docx, pptx, pypdf, pdfplumber, reportlab, matplotlib"]);
const MISSING = "skills smoke tests need LibreOffice, poppler and the Python libraries in skills/requirements.txt";
if (!ready && process.env.SF_SKILLS_REQUIRE) throw new Error(MISSING);
if (!ready) console.warn(`${MISSING}; skipped`);

/** The first fenced code block in a language from a skill's SKILL.md. */
function example(skill: string, lang: string) {
  const md = readFileSync(path.join(ROOT, skill, "SKILL.md"), "utf8");
  const m = new RegExp("```" + lang + "\\n([\\s\\S]*?)```").exec(md);
  if (!m) throw new Error(`${skill}/SKILL.md has no ${lang} example`);
  return m[1]!;
}

function workspace() {
  const ws = mkdtempSync(path.join(os.tmpdir(), "sf-skill-"));
  for (const d of ["uploads", "outputs", "scratch"]) mkdirSync(path.join(ws, d));
  return ws;
}

const env = { ...process.env, SF_SKILLS: ROOT };
const run = (ws: string, cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: ws, env, encoding: "utf8", timeout: 180_000 });
const bash = (ws: string, script: string) => run(ws, "bash", ["-c", script]);

function renders(ws: string, file: string, pages: number) {
  const out = bash(ws, `bash "$SF_SKILLS/shared/render_check.sh" ${file} ${pages}`);
  const pngs = out.split("\n").filter((l) => l.endsWith(".png"));
  expect(pngs.length).toBeGreaterThan(0);
  for (const p of pngs) expect(readFileSync(path.join(ws, p)).subarray(1, 4).toString()).toBe("PNG");
  return out;
}

describe.skipIf(!ready)("skills work as their instructions say", () => {
  it("lists exactly the four skills, each with a name and a description", () => {
    const dirs = readdirSync(ROOT).filter((d) => existsSync(path.join(ROOT, d, "SKILL.md"))).sort();
    expect(dirs).toEqual(["docx", "pdf", "pptx", "xlsx"]);
    for (const d of dirs) {
      const md = readFileSync(path.join(ROOT, d, "SKILL.md"), "utf8");
      expect(md).toMatch(new RegExp(`^---\\nname: ${d}\\ndescription: .{40,}\\n---`));
      expect(md.split("\n").length).toBeLessThan(400);
    }
  });

  it("docx: the example builds a document that passes check_docx.py and renders", () => {
    const ws = workspace();
    run(ws, "python3", ["-c", "import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as p; f,a=p.subplots(); a.plot([1,2,3]); f.savefig('scratch/chart.png')"]);
    writeFileSync(path.join(ws, "scratch/build.js"), example("docx", "js"));
    run(ws, "node", ["scratch/build.js"]);
    const report = run(ws, "python3", [path.join(ROOT, "docx/scripts/check_docx.py"), "outputs/project_update.docx"]);
    expect(report).not.toMatch(/^(WARN|FAIL)/m);
    expect(renders(ws, "outputs/project_update.docx", 2)).toMatch(/^pages: [12] /);
  }, 240_000);

  it("xlsx: the example builds a model with live formulas; recalc stores results; checks pass", () => {
    const ws = workspace();
    writeFileSync(path.join(ws, "scratch/build.py"), example("xlsx", "python"));
    run(ws, "python3", ["scratch/build.py"]);
    expect(run(ws, "python3", [path.join(ROOT, "xlsx/scripts/recalc.py"), "outputs/revenue_model.xlsx"])).toMatch(/(\d+) formula\(s\) calculated\nno errors/);
    const report = run(ws, "python3", [path.join(ROOT, "xlsx/scripts/check_formulas.py"), "outputs/revenue_model.xlsx"]);
    expect(report).not.toMatch(/^(WARN|FAIL)/m);
    const total = run(ws, "python3", ["-c", "from openpyxl import load_workbook; ws=load_workbook('outputs/revenue_model.xlsx', data_only=True)['Model']; print(round(ws.cell(ws.max_row, 3).value))"]);
    // 1200 seats at $40, growing 5% a month for 12 months.
    expect(Number(total)).toBe(Math.round(Array.from({ length: 12 }, (_, i) => 1200 * 1.05 ** i * 40).reduce((a, b) => a + b, 0)));
    renders(ws, "outputs/revenue_model.xlsx", 2);
  }, 240_000);

  it("pptx: the example builds a deck that passes check_pptx.py and renders every slide", () => {
    const ws = workspace();
    writeFileSync(path.join(ws, "scratch/build.js"), example("pptx", "js"));
    const out = execFileSync("node", ["scratch/build.js"], { cwd: ws, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(out).toBe("");
    const report = run(ws, "python3", [path.join(ROOT, "pptx/scripts/check_pptx.py"), "outputs/q3_review.pptx"]);
    expect(report).not.toMatch(/^FAIL/m);
    expect(report).toMatch(/slide count: 7/);
    expect(renders(ws, "outputs/q3_review.pptx", 7)).toMatch(/^pages: 7 \(rendered 7\)/);
  }, 240_000);

  it("pdf: the reportlab example renders; forms list, fill and refuse bad values; pages merge and rotate", () => {
    const ws = workspace();
    writeFileSync(path.join(ws, "scratch/build.py"), example("pdf", "python"));
    run(ws, "python3", ["scratch/build.py"]);
    expect(renders(ws, "outputs/summary.pdf", 1)).toMatch(/^pages: 1 /);
    expect(run(ws, "pdftotext", ["outputs/summary.pdf", "-"])).toContain("Revenue grew 18%.");

    run(ws, "python3", ["-c", `
from reportlab.pdfgen import canvas
c = canvas.Canvas("uploads/form.pdf"); c.drawString(100, 750, "Form"); f = c.acroForm
f.textfield(name="full_name", x=100, y=700, width=200, height=20, fieldFlags="required")
f.checkbox(name="paid", x=100, y=650, size=15, fieldFlags="")
f.choice(name="kind", x=100, y=600, width=100, height=20, options=["Annual", "Sick"], value="Annual")
c.save()`]);
    const fields = JSON.parse(run(ws, "python3", [path.join(ROOT, "pdf/scripts/fill_form.py"), "list", "uploads/form.pdf"]));
    expect(fields.map((f: { name: string; type: string }) => `${f.name}:${f.type}`)).toEqual(["full_name:text", "paid:checkbox", "kind:choice"]);
    writeFileSync(path.join(ws, "scratch/v.json"), JSON.stringify({ full_name: "Dana Ortiz", paid: true, kind: "Sick" }));
    expect(run(ws, "python3", [path.join(ROOT, "pdf/scripts/fill_form.py"), "fill", "uploads/form.pdf", "scratch/v.json", "outputs/filled.pdf"])).toMatch(/filled 3 field/);
    const back = JSON.parse(run(ws, "python3", [path.join(ROOT, "pdf/scripts/fill_form.py"), "list", "outputs/filled.pdf"]));
    expect(Object.fromEntries(back.map((f: { name: string; value: string }) => [f.name, f.value]))).toEqual({ full_name: "Dana Ortiz", paid: "/Yes", kind: "Sick" });
    writeFileSync(path.join(ws, "scratch/bad.json"), JSON.stringify({ nope: 1, kind: "Holiday" }));
    const bad = spawnSync("python3", [path.join(ROOT, "pdf/scripts/fill_form.py"), "fill", "uploads/form.pdf", "scratch/bad.json", "outputs/x.pdf"], { cwd: ws, encoding: "utf8" });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/no field named 'nope'[\s\S]*'Holiday' is not one of/);
    expect(existsSync(path.join(ws, "outputs/x.pdf"))).toBe(false);

    run(ws, "python3", [path.join(ROOT, "pdf/scripts/pages.py"), "merge", "outputs/pack.pdf", "outputs/summary.pdf", "outputs/filled.pdf:1"]);
    expect(run(ws, "pdfinfo", ["outputs/pack.pdf"])).toMatch(/Pages:\s+2/);
    run(ws, "python3", [path.join(ROOT, "pdf/scripts/pages.py"), "rotate", "outputs/pack.pdf", "90", "outputs/rotated.pdf", "2"]);
    expect(run(ws, "python3", ["-c", "from pypdf import PdfReader; print([p.rotation for p in PdfReader('outputs/rotated.pdf').pages])"]).trim()).toBe("[0, 90]");
  }, 240_000);

  it("pdf: tables come out as CSV", () => {
    const ws = workspace();
    run(ws, "python3", ["-c", `
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle
from reportlab.lib import colors
t = Table([["Item", "Qty", "Price"], ["Widget", "4", "$12.00"], ["Gadget", "1", "$99.50"]])
t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, colors.black)]))
SimpleDocTemplate("uploads/invoice.pdf").build([t])`]);
    const out = run(ws, "python3", [path.join(ROOT, "pdf/scripts/extract_tables.py"), "uploads/invoice.pdf"]);
    expect(out).toMatch(/invoice-p1-t1.csv: 3 rows x 3 cols; header: \['Item', 'Qty', 'Price'\]/);
    expect(readFileSync(path.join(ws, "scratch/tables/invoice-p1-t1.csv"), "utf8")).toBe("Item,Qty,Price\r\nWidget,4,$12.00\r\nGadget,1,$99.50\r\n");
  }, 120_000);

  it("the checkers catch the classic mistakes", () => {
    const ws = workspace();
    run(ws, "python3", ["-c", `
from docx import Document
d = Document(); p = d.add_paragraph(); r = p.add_run("Risks"); r.bold = True
d.add_paragraph(""); d.add_paragraph(""); d.add_paragraph("TODO: fill in")
d.save("outputs/bad.docx")
from openpyxl import Workbook
wb = Workbook(); ws = wb.active
ws.append(["Item", "Cost"]); ws.append(["A", 10]); ws.append(["B", "=B2/0"]); ws.append(["Total", 10])
wb.save("outputs/bad.xlsx")`]);
    const docx = spawnSync("python3", [path.join(ROOT, "docx/scripts/check_docx.py"), "outputs/bad.docx"], { cwd: ws, encoding: "utf8" });
    expect(docx.status).toBe(1);
    expect(docx.stdout).toMatch(/WARN\s+no bold paragraphs posing as headings: Risks/);
    expect(docx.stdout).toMatch(/WARN\s+no empty paragraphs for spacing: 2/);
    expect(docx.stdout).toMatch(/FAIL\s+no placeholder text: TODO/);
    const recalc = spawnSync("python3", [path.join(ROOT, "xlsx/scripts/recalc.py"), "outputs/bad.xlsx"], { cwd: ws, encoding: "utf8" });
    expect(recalc.status).toBe(1);
    expect(recalc.stdout).toContain("Sheet!B3: #DIV/0! from =B2/0");
    const xlsx = spawnSync("python3", [path.join(ROOT, "xlsx/scripts/check_formulas.py"), "outputs/bad.xlsx"], { cwd: ws, encoding: "utf8" });
    expect(xlsx.stdout).toMatch(/FAIL\s+no formula errors/);
    expect(xlsx.stdout).toMatch(/FAIL\s+totals are formulas: Sheet!B4/);
    // recalc keeps the formula itself; LibreOffice's own save would have rewritten it.
    expect(run(ws, "python3", ["-c", "from openpyxl import load_workbook; print(load_workbook('outputs/bad.xlsx').active['B3'].value)"]).trim()).toBe("=B2/0");
  }, 240_000);
});
