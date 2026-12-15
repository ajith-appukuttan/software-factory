# Stage 10: Skills (docx, xlsx, pptx, pdf)

> **Phase:** MVP · **Estimate:** 1 week · **Depends on:** 03, 08 · **Unblocks:** user-added skills (later)

## Goal

Folders of instructions and helper scripts that teach the agent to make professional Word, Excel, PowerPoint and PDF files. Skills load only when a task needs them.

## Why

Models can write code that produces a .docx or .xlsx, but without guidance the results look plain and often have subtle problems (hard-coded numbers instead of formulas, broken styles, overflowing slides). Skills encode the know-how once and keep the base prompt small.

## Design

```
skills/
├── docx/
│   ├── SKILL.md            # instructions (frontmatter: name, description)
│   ├── scripts/
│   │   ├── build_docx.js   # helpers on top of the `docx` npm library
│   │   └── render_check.sh # docx → pdf → png pages for self-checking
│   └── templates/
│       └── styles.json
├── xlsx/
│   ├── SKILL.md
│   └── scripts/{recalc.py, check_formulas.py}
├── pptx/
│   ├── SKILL.md
│   └── scripts/{layouts.js, render_check.sh}
└── pdf/
    ├── SKILL.md
    └── scripts/{fill_form.py, merge.py, extract_tables.py}
```

- Mounted **read-only** into each sandbox at `/skills`.
- The system prompt lists each skill's name and description (one line each).
- A `load_skill({ name })` tool returns the full `SKILL.md`. That's the only time its instructions enter the context.

This is the same pattern as Anthropic's Agent Skills; if the SDK version you use supports skills natively, use that and keep this folder layout.

## Steps

### 1. Loader (`apps/server/src/skills/loader.ts` and in the runner)

```ts
import matter from "gray-matter";

export async function listSkills(root = "/skills") {
  const dirs = await fs.readdir(root, { withFileTypes: true });
  return Promise.all(dirs.filter(d => d.isDirectory()).map(async d => {
    const { data } = matter(await fs.readFile(path.join(root, d.name, "SKILL.md"), "utf8"));
    return { name: data.name ?? d.name, description: data.description ?? "" };
  }));
}

export const skillsPromptSection = (skills: SkillMeta[]) => `
Skills (load one with load_skill before building that kind of file):
${skills.map(s => `- ${s.name}: ${s.description}`).join("\n")}
`;
```

`load_skill` returns the body of `SKILL.md` and the list of files in that skill's folder.

### 2. Ordering rule in the system prompt

```
Gather and check the material first (research, data, numbers), then load the skill
and build the file. A polished file with thin content is a failure.
```

### 3. Write the four skills

Each `SKILL.md` follows the same outline: **When to use · Tools and libraries · Step-by-step · Style rules · Self-check · Common mistakes.**

#### docx

- Library: `docx` (npm), via `scripts/build_docx.js` helpers (`heading()`, `para()`, `bullets()`, `table()`, `pageNumbers()`).
- Rules: real heading styles (so the navigation pane and TOC work); 11 pt body; tables with header rows; no manual line breaks for spacing; page numbers in the footer.
- Editing an existing .docx: unzip, edit `word/document.xml` carefully, rezip; or `python-docx` for simple changes.
- Self-check: `render_check.sh file.docx` → PDF → PNG of the first 3 pages; look at them with the Read tool.

#### xlsx

- Library: `openpyxl`.
- Rules: **formulas, not pasted values**, for anything derived; inputs in one clearly marked area (blue font), calculations in black; number formats on every numeric column; freeze the header row; column widths set; one idea per sheet; native charts (`openpyxl.chart`).
- Self-check: `recalc.py` (LibreOffice headless recalculation) then `check_formulas.py` lists any `#REF!`, `#DIV/0!`, `#NAME?` cells.

#### pptx

- Library: `pptxgenjs`, with `scripts/layouts.js` providing title, section, two-column, chart and big-number layouts.
- Rules: one idea per slide; a headline that states the point; at most ~6 lines of text; 16:9; consistent fonts; charts as native charts; speaker notes for detail.
- Self-check: render to PNG and look for overflow and overlap.

#### pdf

- Create: `reportlab` (or make a docx and convert).
- Read and extract: `pdfplumber` for text and tables.
- Merge, split, rotate: `pypdf` / `qpdf`.
- Fill forms: `scripts/fill_form.py` (list fields, fill by name, flatten).

### 4. Self-checking by looking

The agent can read PNGs with the Read tool, which lets it see its own output. Every render-check script produces `scratch/check/page-N.png`. `SKILL.md` tells the agent to look at them and fix what's wrong before `send_file`.

### 5. Evals

Add to `evals/tasks/`:

| id | Check |
|---|---|
| `docx-memo` | Uses Heading 1/2 styles; has page numbers; no empty paragraphs used as spacing |
| `xlsx-budget` | ≥ 80% of derived cells are formulas; no error values after recalculation |
| `pptx-pitch` | 8–12 slides; no text box overflows (check with `python-pptx` bounds) |
| `pdf-form` | All required fields filled |

Plus a human review of 5 samples per format: "Would you send this as is?"

## Files

- `skills/{docx,xlsx,pptx,pdf}/**`
- `sandbox/runner/src/tools/loadSkill.ts`
- `apps/server/src/skills/loader.ts`
- Sandbox: mount `./skills:/skills:ro`

## Tests

- Loader parses frontmatter; a skill without `SKILL.md` is skipped with a warning.
- `load_skill("nope")` returns a helpful error listing valid names.
- Each helper script has a smoke test run in the sandbox image in CI (build a tiny file, render it).

## Done when

- [ ] Document evals improve against the Stage 02 baseline.
- [ ] Human review: 4 of 5 samples per format rated "would send as is".
- [x] Skill instructions appear in context only after the agent loads the skill (end-to-end test).

## Risks

- **Skills drift from the libraries:** pin library versions in the sandbox image; test scripts in CI.
- **Too much instruction text:** keep each `SKILL.md` under ~400 lines; move details into scripts.

## As built

- **Native SDK skills, not a `load_skill` tool.** The Agent SDK now supports skills: `skills/` is a local
  plugin (`.claude-plugin/plugin.json`, name `sf`, `"skills": "./"`), passed as `plugins`, with
  `skills: ["sf:docx", …]` and `Skill` added to the tools. Checked against the real SDK first: the first
  request lists names and descriptions only; the `SKILL.md` body arrives after the `Skill` call. Passing our
  names (not `"all"`) hides the SDK's own built-in skills. The folder layout is the one planned.
- **Loading a skill doesn't go through `canUseTool`** (the SDK runs it directly). It only adds text, so
  it's harmless, but skill loads aren't in the audit log; they still show in the activity log.
- **Loader:** `loadSkills()` in `packages/agent` (no gray-matter; a small frontmatter reader). Folders
  without `SKILL.md` (`shared/`, `node_modules/`) are skipped; a `SKILL.md` without a description is skipped
  with a warning. The system prompt names the skills and adds the ordering rule (material first, then the
  skill, then the file).
- **`$SF_SKILLS`** tells scripts where the skills are: `/skills` in the image, the repo's `skills/` with the
  process driver, set in the SDK's environment.
- **Image:** skills are deployed with their own pinned `docx`/`pptxgenjs` (`@sf/skills` package) and
  copied to `/skills`, owned by root, instead of a bind mount, so skills and libraries ship together. Python
  libraries pinned in `skills/requirements.txt`; added the Carlito font (Calibri's metrics) for faithful
  renders.
- **Scripts as built:** `render_check.sh` is shared (`skills/shared/`). `recalc.py` stores LibreOffice's
  results in the original file instead of saving LibreOffice's copy, which rewrites formulas (it lowercased
  `FOO(1)` and `Assumptions!B1` in a test). PDF page operations are one script, `pages.py`
  (merge/split/pick/rotate), instead of `merge.py`. Checkers added for Word (`check_docx.py`) and PowerPoint
  (`check_pptx.py`).
- **Found by looking at renders:** images clipped to one line (line spacing read as exact; fixed with
  `lineRule: auto`); every bar a different colour in one-series charts; number headers left-aligned over
  right-aligned money; wide sheets splitting across printed pages; bold cells falling back to a serif font
  when `Font()` names none. All fixed in the helpers or the instructions.
- **Evals:** `docx-memo`, `xlsx-budget`, `pptx-pitch`, `pdf-form` (tag `skills`), graded from the files'
  XML (`evals/src/office.ts`) and `pdf-lib`, so grading needs no Python. "Derived cells are formulas" counts
  typed-in numbers that aren't in the input CSV as pasted results. Golden outputs are built with the skills
  (`evals/scripts/make_skill_goldens.sh`). `pnpm eval --no-skills` gives the baseline; result files and
  `eval:compare` record which skills were on.
- **Tests:** each `SKILL.md`'s main example runs as written and passes its checker and a render; the
  checkers catch planted mistakes; form filling refuses unknown fields and bad options; loader and agent
  wiring; end to end with the real runner and SDK (list → load → build a .docx with the helpers → send).
  CI runs the skills tests inside the sandbox image.
- **Not done here (needs a model and people):** the eval comparison against the Stage 02 baseline and the
  human review of 5 samples per format. Run `pnpm --filter @sf/evals eval --filter skills --repeat 5` with and
  without `--no-skills`.

## Next

[Stage 11: Web search and fetch](./11-web-search-and-fetch.md)
