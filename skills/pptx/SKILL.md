---
name: pptx
description: Make or edit PowerPoint decks (.pptx) with one idea per slide, headlines that state the point, native charts and speaker notes. Load before creating or changing any .pptx.
---

# PowerPoint decks (.pptx)

## When to use

The deliverable is a `.pptx`, or you're changing a deck the person gave you.

## Tools

- **New decks:** `$SF_SKILLS/pptx/scripts/layouts.js`, slide layouts on top of `pptxgenjs`. Load it with
  `require(process.env.SF_SKILLS + "/pptx/scripts/layouts.js")`; the library itself is `sf.PptxGenJS`.
- **Editing an existing deck:** `python-pptx`.
- **Checks:** `python3 $SF_SKILLS/pptx/scripts/check_pptx.py FILE` (overflow, overlap, off-slide shapes,
  crowded slides) and `bash $SF_SKILLS/shared/render_check.sh FILE 20` (slides to PNG).

## Steps: a new deck

1. **Content first.** Gather the facts and numbers, then write the storyline as a list of slide
   headlines. Read only the headlines in order: they should tell the whole story. A deck for a 20-minute
   talk is usually 8–12 slides.
2. Build it in a script in `scratch/` and run it with `node`:

```js
const sf = require(process.env.SF_SKILLS + "/pptx/scripts/layouts.js");

(async () => {
  const d = sf.deck({ title: "Q3 sales review" });
  sf.titleSlide(d, { title: "Q3 sales review", subtitle: "Sales team · October 2026" });
  sf.bigNumberSlide(d, { title: "We beat the target by 12%", number: "$4.2M", label: "Q3 revenue",
    context: "Target was $3.75M; Q2 was $3.4M", notes: "Lead with the headline number." });
  sf.chartSlide(d, { title: "Germany drove most of the growth", type: "column",
    labels: ["UK", "France", "Germany", "Spain"], series: [{ name: "Revenue ($k)", values: [820, 610, 1200, 340] }],
    format: "$#,##0", takeaway: "Germany alone is a third of new revenue." });
  sf.bulletsSlide(d, { title: "Three things changed this quarter", bullets: [
    "Germany opened in July and reached $1.2M",
    ["Enterprise deals doubled", ["Siemens and Bosch signed"]],
    "Churn fell from 3.0% to 2.1%",
  ], notes: "Details for the speaker go here, not on the slide." });
  sf.twoColumnSlide(d, { title: "Two options for Q4",
    left: { heading: "Expand in Germany", bullets: ["Hire 2 reps", "$300k"] },
    right: { heading: "Enter Italy", bullets: ["Partner-led", "$150k"] } });
  sf.tableSlide(d, { title: "Top open deals", rows: [["Deal", "Stage", "Value"], ["Bosch", "Negotiation", "$310k"]],
    align: ["left", "left", "right"] });
  sf.sectionSlide(d, { kicker: "Part 2", title: "Plan for Q4" });
  await sf.save(d, "outputs/q3_review.pptx");
})();
```

Layouts: `titleSlide`, `sectionSlide`, `bulletsSlide`, `twoColumnSlide`, `chartSlide` (`column`, `bar`,
`line`, `pie`, `doughnut`, `area`), `bigNumberSlide`, `tableSlide`, `imageSlide`. All take `notes`. When a
layout prints a warning (too many bullets, text overflowing), shorten the content; don't ignore it.

3. Check (below), fix, check again. Then send.

## Style rules

- **One idea per slide.** The title is a sentence that states the point ("Germany drove most of the
  growth"), not a label ("Revenue by country").
- **At most ~6 short lines** of text per slide, no full paragraphs. Detail goes in the speaker notes.
- **Charts are native** (`chartSlide`), so they stay editable; one message per chart, say it in the title
  or `takeaway`. Pick the plain type: column/bar to compare, line for time, pie only for 2–4 parts of a whole.
- Numbers formatted the way people say them ($4.2M, 38%), same decimals throughout.
- 16:9, the layouts' fonts and colours throughout. If the person gave you a brand colour, pass it:
  `sf.deck({ theme: { accent: "0B5FFF", palette: ["0B5FFF", …] } })`.
- Text at least 14 pt on slides (18–20 pt for bullets).

## Changing a deck the person gave you

Copy it to `outputs/` and edit the copy with `python-pptx`. Reuse their layouts
(`prs.slide_layouts[...]`) and placeholders so new slides match; change text through runs
(`shape.text_frame.paragraphs[i].runs[j].text`) to keep formatting. Don't rebuild a branded deck with the
layouts above unless they ask for a new design.

## Self-check

```bash
python3 $SF_SKILLS/pptx/scripts/check_pptx.py outputs/q3_review.pptx
bash $SF_SKILLS/shared/render_check.sh outputs/q3_review.pptx 20
```

Fix every FAIL. Then **open each PNG with the Read tool**: text cut off or crowded, labels overlapping in
charts, slides that say two things, inconsistent fonts. Fix and render again before you send.

## Common mistakes

- Titles that are topics, not points.
- Copying a document's paragraphs onto slides.
- Charts pasted as images when the data is at hand (use `chartSlide`).
- Too many slides for the time, or a deck with no clear ask or conclusion at the end.
- Numbers on slides that don't match the source; re-check them against the data.
