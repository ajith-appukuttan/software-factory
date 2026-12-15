#!/usr/bin/env bash
# Rebuilds the golden outputs of the document evals with the skills' own helpers
# (needs node, python3 with skills/requirements.txt, LibreOffice). Run from anywhere.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tasks="$here/../tasks"
export SF_SKILLS="$here/../../skills"
node "$here/goldens/docx_memo.cjs" "$tasks/docx-memo/golden/turn-1/office_move_memo.docx"
python3 "$here/goldens/xlsx_budget.py" "$tasks/xlsx-budget/inputs/team_costs.csv" "$tasks/xlsx-budget/golden/turn-1/team_budget.xlsx"
python3 "$SF_SKILLS/xlsx/scripts/recalc.py" "$tasks/xlsx-budget/golden/turn-1/team_budget.xlsx"
node "$here/goldens/pptx_pitch.cjs" "$tasks/pptx-pitch/golden/turn-1/tidewell_pitch.pptx"
python3 "$SF_SKILLS/pdf/scripts/fill_form.py" fill "$tasks/pdf-form/inputs/leave_form.pdf" "$here/goldens/pdf_form.json" "$tasks/pdf-form/golden/turn-1/leave_form_filled.pdf"
