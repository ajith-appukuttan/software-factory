# Evals

A fixed set of realistic tasks with automatic checks. Run them after any change to prompts, tools, skills
or models to see whether the agent got better or worse. Design: [docs/stages/02-eval-harness.md](../docs/stages/02-eval-harness.md).

## Running

```bash
pnpm --filter @sf/evals eval                         # every task once (needs ANTHROPIC_API_KEY in .env)
pnpm --filter @sf/evals eval --filter csv-chart,pdf  # by task id or tag
pnpm --filter @sf/evals eval --repeat 3              # agents vary; use 3 runs for comparisons
pnpm --filter @sf/evals eval:dry                     # check the checks; no model calls, free
pnpm --filter @sf/evals eval:compare results/a.json results/b.json
```

Other options: `--concurrency N` (default 2), `--model <id>`, `--no-rubric`, `--keep` (keep passing
workspaces), `--min-pass-rate 0.8` (exit non-zero below it), `--no-skills` (run without `skills/`, to
measure what the skills add: compare the two result files with `pnpm eval:compare`), `--no-subagents` (the
main agent alone; researchers and workers use `MODEL_FAST` when it's set).

The document tasks (`--filter skills`: `docx-memo`, `xlsx-budget`, `pptx-pitch`, `pdf-form`) need what
the skills' scripts use: LibreOffice, poppler and `pip install -r skills/requirements.txt`. Their golden
outputs are rebuilt with `scripts/make_skill_goldens.sh`.

Each run prints a table and writes `results/<timestamp>.json` (git SHA, model, per-task checks, tokens,
cost, time). Workspaces of failed tasks are kept under `tmp/evals/<timestamp>/` so you can see what the agent made.

> Until the sandbox (Stage 03), the agent's shell commands run on the machine running the evals.
> Run them in CI or a throwaway environment.

## Tasks

| Task | Tests | Checks |
|---|---|---|
| `csv-chart` | Data analysis and charting | PNG chart; top 3 regions in order with exact totals |
| `xlsx-model` | Spreadsheet with real formulas | Sheets named right; ≥ 36 formulas; refer to assumptions; SUM totals |
| `docx-report` | Word report from rough notes | Heading styles; Risks/Next steps; risks table; facts kept · rubric |
| `deck-outline` | Pitch deck from a brief | 6–8 slides, each titled; mentions product and ask |
| `research-summary` | Briefing from 3 articles | Under 400 words; every article named; key figures · rubric |
| `data-cleanup` | Messy CSV clean-up | 40 unique rows; title-case names; lower-case emails; E.164 phones |
| `file-rename` | Renaming by a rule | Exact new names; non-matching files skipped; bytes unchanged |
| `pdf-extract` | Table out of a PDF | 7 rows, no total row; plain numbers; sums to the invoice |
| `multi-step-plan` | Plan with constraints | ≥ 8 tasks; valid dates in window; listed owners; ordering rules |
| `follow-up-edit` | Two-turn edit | FAQ gains parking; Overview and Details unchanged between turns |
| `research-5-companies` | Parallel research (subagents) | Year and city right for all five; ≥ 3 sites cited; ≥ 3 researchers. Compare time with `--no-subagents`: the bar is under half |
| `review-catches-error` | Independent review (subagents) | Seeded wrong total fixed; other totals and wording unchanged; a reviewer was used |

## Adding a task

1. Create `tasks/<id>/task.md`: YAML frontmatter (`id`, `timeout_s`, `tags`, optional `rubric_pass`) and the
   prompt. Separate turns with a line `---turn---`. Name the exact output files in the prompt.
2. Add its inputs and answers to `scripts/make_fixtures.py`, and run `pnpm --filter @sf/evals fixtures`. This writes
   `inputs/`, `expected.json` and `golden/turn-N/` (what a correct agent would produce).
3. Write `tasks/<id>/check.ts`: a default export taking a `CheckContext` and returning named pass/fail
   results. Read numbers from `ctx.expected`, never hard-code them.
4. Optional: `rubric.md` for qualities code can't judge (scored 1–5 by a model; skipped without an API key).
5. Add a case to `src/mutations.test.ts` that breaks the golden output the way an agent might and expects
   your check to catch it.
6. `pnpm --filter @sf/evals test`: every check must pass on golden outputs and fail on an empty folder.

Prefer code checks. Add a hard task whenever a real user hits a failure.

## CI

- `ci.yml` runs the eval unit tests (including the golden validation) on every PR, with no model calls.
- `evals-nightly.yml` runs the real suite nightly on `main`, on demand, and on PRs labelled `run-evals`.
  It needs the repo secret `ANTHROPIC_API_KEY` and the repo variable `MODEL_MAIN` (optionally `EVAL_GRADER_MODEL`).
  Results are uploaded as a build artifact.
