---
name: docx
description: Make or edit Word documents (.docx) that look professionally made — reports, memos, letters, proposals. Load before creating or changing any .docx.
---

# Word documents (.docx)

## When to use

Any time the deliverable is a `.docx`, or you are changing one the person gave you. For a PDF that is
mostly text (a report, a letter), it's often easiest to build the `.docx` with this skill and convert it
(see "PDF from a document" below).

## Tools

All helper paths start with `$SF_SKILLS` (the skills folder; it's set in your shell).

- **New documents:** `$SF_SKILLS/docx/scripts/build_docx.js`, helpers on top of the `docx` npm library.
  Load it in a Node script with `require(process.env.SF_SKILLS + "/docx/scripts/build_docx.js")`.
  `docx` itself isn't installed where your scripts are; use it through the helpers' `sf.docx`.
- **Editing an existing file:** `python-docx` (Python) for text, tables and styles.
- **Checks:** `python3 $SF_SKILLS/docx/scripts/check_docx.py FILE` and
  `bash $SF_SKILLS/shared/render_check.sh FILE` (pages to PNG, to look at).

## Steps: a new document

1. Have the content ready first: facts checked, numbers worked out, the outline decided. A polished file
   with thin content is a failure.
2. Write a script in `scratch/` (e.g. `scratch/build_report.js`) and run it with `node`:

```js
const sf = require(process.env.SF_SKILLS + "/docx/scripts/build_docx.js");

(async () => {
  const doc = sf.document({
    title: "Project Atlas: weekly update",
    subtitle: "For the leadership team · 15 December 2026",
    header: "Project Atlas",            // shown from page 2
    pageSize: "A4",                     // or "Letter" for US readers
    children: [
      sf.heading("Summary", 1),
      sf.para("Launch is **on track** for 3 March; one risk needs a decision this week."),
      sf.heading("Progress", 1),
      sf.bullets(["Design review done", ["Pricing agreed", ["Enterprise tier at $40/seat"]]]),
      sf.heading("Risks", 1),
      sf.table(
        [["Risk", "Owner", "Mitigation"], ["Vendor delay", "Priya", "Second supplier on standby"]],
        { widths: [35, 15, 50] },
      ),
      sf.heading("Next steps", 1),
      sf.numbered(["Sign the vendor contract (Priya, Fri)", "Freeze scope (Sam, Mon)"]),
      sf.image("scratch/chart.png", { widthInches: 5.5, caption: "Figure 1: Weekly sign-ups" }),
    ],
  });
  await sf.save(doc, "outputs/project_update.docx");
})();
```

Helpers: `heading(text, 1|2|3)`, `para(text, { align, size })`, `bullets(items)`, `numbered(items)`,
`table(rows, { widths, align, header })`, `image(path, { widthInches, caption })`, `pageBreak()`,
`toc()`. Text in `para`, list items and table cells accepts `**bold**`, `*italic*` and `[label](https://…)`.
Lists and `image` return arrays; put them straight into `children` (arrays are flattened).

3. Charts: draw them with matplotlib into `scratch/`, at `dpi=200`, then `sf.image(...)`. Label the axes
   and give the chart a caption that says what it shows.
4. Check (below), fix, check again. Then send the file.

## Steps: changing a document the person gave you

Never overwrite their file. Copy it to `outputs/` under a new name and edit the copy:

```python
from docx import Document
doc = Document("outputs/contract_v2.docx")
for p in doc.paragraphs:
    if "30 days" in p.text:
        for r in p.runs:                     # edit runs, not p.text, to keep formatting
            r.text = r.text.replace("30 days", "45 days")
doc.save("outputs/contract_v2.docx")
```

- Text can be split across several runs; if a phrase doesn't match run by run, rebuild that paragraph's
  runs carefully, copying the first run's formatting.
- Keep the document's own styles: add paragraphs with `doc.add_paragraph(text, style="Heading 2")` or by
  copying an existing paragraph, never with direct fonts and sizes.
- Tracked changes or comments the person asked for need the XML (`word/document.xml`, `<w:ins>`, `<w:del>`,
  `<w:comment>`): unzip, edit with care, zip again, and open the result to prove it still works.

## Style rules

- **Real styles only.** Title for the title; Heading 1/2/3 for sections, in order (no Heading 3 straight
  under a Heading 1). Never fake a heading with a bold Normal paragraph.
- **Body text 11 pt** (10–12). Don't change sizes by hand to squeeze or stretch content.
- **Spacing comes from styles.** No empty paragraphs and no line breaks to make space; use `pageBreak()`
  for a new page.
- **Tables:** a header row (the helper marks it, so it repeats on each page), right-aligned numbers with the
  same decimals, units in the header ("Cost ($)"), widths that fit the content.
- **Page numbers** in the footer (the helper does it). A running header from page 2 for longer documents.
- Short paragraphs, specific headings ("Risks and mitigations", not "Section 3"), dates written out.
- Use the person's spelling, terms and date format. A4 outside the US; Letter for US readers.

## Self-check

```bash
python3 $SF_SKILLS/docx/scripts/check_docx.py outputs/project_update.docx
bash $SF_SKILLS/shared/render_check.sh outputs/project_update.docx 3
```

Fix every FAIL, and every WARN unless you have a reason. Then **open each PNG with the Read tool** and
look: overflowing tables, a heading alone at the bottom of a page, images that are too big or blurry, odd
gaps, text that's hard to read. Fix and render again. Only then send the file.

## PDF from a document

```bash
soffice --headless --convert-to pdf --outdir outputs outputs/project_update.docx
```

Check the PDF with `render_check.sh` too.

## Common mistakes

- Writing `p.text = ...` on an existing paragraph: it wipes the formatting of every run.
- Content from memory: every number and name must come from the person's material or your research.
- Leaving "TBD", "Lorem ipsum" or `[insert …]` in the file; `check_docx.py` fails on these.
- Huge images: set `widthInches`; full width is about 6.3 inches on A4.
- Tables wider than the page: give `widths`, shorten headers, or turn the table into a list.
- Forgetting the person's own file stays untouched: edits go to a copy in `outputs/`.
