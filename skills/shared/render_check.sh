#!/usr/bin/env bash
# Renders the first pages of a document to PNG so you can look at them with the Read tool.
#   render_check.sh FILE [PAGES] [OUTDIR]
# FILE: .docx .xlsx .pptx .odt .pdf (anything LibreOffice opens). PAGES: default 3. OUTDIR: default scratch/check.
# Prints the page count and the PNG paths. Look at every PNG before sending the file.
set -euo pipefail
file="${1:?usage: render_check.sh FILE [PAGES] [OUTDIR]}"
pages="${2:-3}"
out="${3:-scratch/check}"
[ -f "$file" ] || { echo "not found: $file" >&2; exit 1; }
mkdir -p "$out"
base="$(basename "${file%.*}")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

case "${file,,}" in
  *.pdf) pdf="$file" ;;
  *)
    # A throwaway LibreOffice profile: no lock clashes with other runs, no leftovers.
    timeout 120 soffice -env:UserInstallation="file://$tmp/profile" --headless --convert-to pdf --outdir "$tmp" "$file" >/dev/null 2>&1 \
      || { echo "LibreOffice could not convert $file (is it a valid file?)" >&2; exit 1; }
    pdf="$tmp/$base.pdf"
    [ -f "$pdf" ] || { echo "LibreOffice produced no PDF for $file" >&2; exit 1; }
    ;;
esac

total="$(pdfinfo "$pdf" 2>/dev/null | awk '/^Pages:/ {print $2}')"
rm -f "$out/$base"-page-*.png
pdftoppm -png -r 80 -f 1 -l "$pages" "$pdf" "$tmp/page"
n=0
for f in $(ls "$tmp"/page-*.png | sort -V); do
  n=$((n + 1))
  mv "$f" "$out/$base-page-$n.png"
done
echo "pages: ${total:-?} (rendered $n)"
for i in $(seq 1 "$n"); do echo "$out/$base-page-$i.png"; done
