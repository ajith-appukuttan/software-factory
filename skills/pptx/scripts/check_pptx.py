#!/usr/bin/env python3
"""Checks a .pptx for overflowing text, shapes off the slide, overlaps and crowded slides.

    python3 check_pptx.py FILE.pptx [--json]

Prints OK / WARN / FAIL lines (one per problem found); exit 1 on FAIL.
Text fit is estimated (average character width ~0.5 em, line height 1.2), so treat a WARN near the
limit as "look at the rendered slide", and a FAIL as "this overflows".
"""
import json
import math
import re
import sys

from pptx import Presentation
from pptx.util import Emu

PLACEHOLDERS = re.compile(r"\b(lorem ipsum|TODO|TBD|XXX|click to add|\[insert[^\]]*\])", re.I)
EMU_PER_IN = 914400


def inches(v):
    return (v or 0) / EMU_PER_IN


def text_need(tf, box_w):
    """Height in inches the text needs inside a box box_w inches wide."""
    total = 0.0
    for p in tf.paragraphs:
        size = None
        for r in p.runs:
            if r.font.size:
                size = r.font.size.pt
                break
        A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        fields = p._p.findall(f"{A}fld")  # slide numbers, dates: not runs, but text all the same
        if size is None:
            for f in fields:
                rpr = f.find(f"{A}rPr")
                if rpr is not None and rpr.get("sz"):
                    size = int(rpr.get("sz")) / 100
                    break
        if size is None:  # the box's own list style (used by slide-number placeholders)
            d = tf._txBody.find(f"{A}lstStyle/{A}lvl{(p.level or 0) + 1}pPr/{A}defRPr")
            if d is not None and d.get("sz"):
                size = int(d.get("sz")) / 100
        size = size or (p.font.size.pt if p.font.size else 18)
        text = "".join(r.text for r in p.runs) + "".join("".join(f.itertext()) for f in fields) or " "
        indent = 0.25 * (p.level or 0) + (0.25 if p._p.pPr is not None and p._p.pPr.find("{http://schemas.openxmlformats.org/drawingml/2006/main}buChar") is not None else 0)
        per_line = max(1, int((max(box_w - indent, 0.3) * 72) / (size * 0.5)))
        lines = sum(max(1, math.ceil(len(seg) / per_line)) for seg in text.split("\n"))
        total += lines * size * 1.2 / 72 + (p.space_after.pt / 72 if p.space_after else 0)
    return total


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        sys.exit(2)
    prs = Presentation(args[0])
    sw, sh = inches(prs.slide_width), inches(prs.slide_height)
    results = []

    def add(status, name, detail=""):
        results.append({"status": status, "check": name, "detail": detail})

    n = len(prs.slides)
    ratio = sw / sh if sh else 0
    add("OK" if abs(ratio - 16 / 9) < 0.02 else "WARN", "16:9 slides", f"{sw:.2f} x {sh:.2f} in")
    add("OK", "slide count", str(n))
    notes = 0
    problems = 0

    for i, slide in enumerate(prs.slides, start=1):
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame.text.strip():
            notes += 1
        boxes = []
        words = 0
        for shape in slide.shapes:
            x, y, w, h = inches(shape.left), inches(shape.top), inches(shape.width), inches(shape.height)
            if shape.left is not None and (x < -0.01 or y < -0.01 or x + w > sw + 0.01 or y + h > sh + 0.01):
                add("FAIL", f"slide {i}: shape inside the slide", f"'{shape.name}' at {x:.2f},{y:.2f} size {w:.2f}x{h:.2f}")
                problems += 1
            if not shape.has_text_frame or not shape.text_frame.text.strip():
                continue
            tf = shape.text_frame
            text = tf.text
            words += len(text.split())
            margin_w = inches(tf.margin_left or Emu(91440)) + inches(tf.margin_right or Emu(91440))
            margin_h = inches(tf.margin_top or Emu(45720)) + inches(tf.margin_bottom or Emu(45720))
            need = text_need(tf, w - margin_w)
            room = h - margin_h
            if need > room * 1.15:
                add("FAIL", f"slide {i}: text fits its box", f"'{text[:50]}…' needs ~{need:.1f} in, box has {room:.1f} in")
                problems += 1
            elif need > room:
                add("WARN", f"slide {i}: text fits its box", f"'{text[:50]}…' is at the limit; look at the render")
                problems += 1
            small = [r.font.size.pt for p in tf.paragraphs for r in p.runs if r.font.size and r.font.size.pt < 12]
            if small:
                add("WARN", f"slide {i}: readable text size", f"{min(small):.0f} pt text in '{text[:40]}'")
                problems += 1
            left = PLACEHOLDERS.findall(text)
            if left:
                add("FAIL", f"slide {i}: no placeholder text", ", ".join(left))
                problems += 1
            boxes.append((shape.name, x, y, w, h, text))

        for a in range(len(boxes)):
            for b in range(a + 1, len(boxes)):
                _, ax, ay, aw, ah, at = boxes[a]
                _, bx, by, bw, bh, bt = boxes[b]
                ox = max(0, min(ax + aw, bx + bw) - max(ax, bx))
                oy = max(0, min(ay + ah, by + bh) - max(ay, by))
                if ox * oy > 0.15 * min(aw * ah, bw * bh):
                    add("WARN", f"slide {i}: text boxes overlap", f"'{at[:30]}' and '{bt[:30]}'")
                    problems += 1
        if words > 90:
            add("WARN", f"slide {i}: not crowded", f"{words} words; aim for under ~60 and move detail to the notes")
            problems += 1

    if problems == 0:
        add("OK", "every slide", "no overflow, overlap or off-slide shapes found")
    add("OK" if notes else "WARN", "speaker notes", f"{notes} of {n} slides have notes")

    if "--json" in sys.argv:
        print(json.dumps(results, indent=2))
    else:
        for r in results:
            print(f"{r['status']:4}  {r['check']}" + (f": {r['detail']}" if r["detail"] else ""))
    sys.exit(1 if any(r["status"] == "FAIL" for r in results) else 0)


if __name__ == "__main__":
    main()
