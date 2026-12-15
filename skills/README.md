# Skills

What the agent knows about making files well. Each folder is one skill: a `SKILL.md` (instructions, with
`name` and `description` in its frontmatter) and the scripts it refers to.

| Skill | For | Scripts |
|---|---|---|
| `docx` | Word documents | `build_docx.js` (helpers on the `docx` library), `check_docx.py` |
| `xlsx` | Excel workbooks | `recalc.py` (LibreOffice calculates, results stored, formulas untouched), `check_formulas.py` |
| `pptx` | PowerPoint decks | `layouts.js` (slide layouts on `pptxgenjs`), `check_pptx.py` |
| `pdf` | Reading, filling, creating, rearranging PDFs | `fill_form.py`, `pages.py`, `extract_tables.py` |
| `shared/` | (not a skill) | `render_check.sh`: any document → PNG pages the agent looks at |

## How the agent uses them

This folder is a Claude plugin (`.claude-plugin/plugin.json`, named `sf`), passed to the Agent SDK. The
agent's context holds only each skill's name and description; it loads the full instructions with the
`Skill` tool (`sf:docx`, …) when a task needs them. Scripts find this folder through `$SF_SKILLS`.

In Docker sandboxes it's baked into the image at `/skills` (owned by root, read-only to the agent),
with pinned libraries: `requirements.txt` for Python, `package.json` for `docx` and `pptxgenjs`. The
process sandbox uses this folder directly; for the scripts to work there, install LibreOffice, poppler
(`pdftoppm`) and `pip install -r skills/requirements.txt`.

## Changing a skill

- Keep `SKILL.md` under ~400 lines; put detail in scripts. Follow the outline: when to use, tools,
  steps, style rules, self-check, common mistakes.
- `pnpm --filter @sf/skills test` runs each `SKILL.md`'s main example as written, then the skill's own
  checks and a render. CI also runs it inside the sandbox image.
- Measure: `pnpm --filter @sf/evals eval --filter skills` against `--no-skills`, then `pnpm eval:compare`.

## Adding a skill

A new folder with a `SKILL.md` whose frontmatter has `name` (same as the folder) and a one-line
`description` saying when to load it. It's picked up on the next sandbox start; the system prompt's
list of skills comes from the folders.
