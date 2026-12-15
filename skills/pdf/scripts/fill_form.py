#!/usr/bin/env python3
"""Lists and fills the fields of a fillable PDF form.

    python3 fill_form.py list FORM.pdf
        Prints every field as JSON: name, type, current value, options, required.
    python3 fill_form.py fill FORM.pdf VALUES.json OUT.pdf [--flatten]
        VALUES.json maps field names to values. Checkboxes take true/false (or their "on" value);
        choices and radio groups take one of their options. --flatten makes the result non-editable.

Unknown field names and invalid options are errors (nothing is written). Prints which required fields
are still empty. Exit 1 if any are.
"""
import json
import sys

from pypdf import PdfReader, PdfWriter

REQUIRED = 1 << 1


def field_type(f):
    ft = f.get("/FT")
    flags = int(f.get("/Ff", 0))
    if ft == "/Btn":
        return "radio" if flags & (1 << 15) else ("button" if flags & (1 << 16) else "checkbox")
    if ft == "/Ch":
        return "choice"
    if ft == "/Sig":
        return "signature"
    return "text"


def on_states(reader, name):
    """Names of a checkbox's or radio group's 'on' appearance states."""
    states = set()
    for page in reader.pages:
        for annot in page.get("/Annots") or []:
            a = annot.get_object()
            parent = a.get("/Parent")
            full = a.get("/T") or (parent.get_object().get("/T") if parent else None)
            if full != name.split(".")[-1]:
                continue
            ap = a.get("/AP", {}).get("/N", {})
            states.update(k for k in ap.keys() if k != "/Off")
    return sorted(s.lstrip("/") for s in states)


def describe(reader):
    out = []
    for name, f in (reader.get_fields() or {}).items():
        t = field_type(f)
        if t in ("button",):
            continue
        item = {"name": name, "type": t, "value": f.get("/V"), "required": bool(int(f.get("/Ff", 0)) & REQUIRED)}
        if t == "choice":
            item["options"] = [o[1] if isinstance(o, list) else o for o in f.get("/Opt", [])]
        if t in ("checkbox", "radio"):
            item["options"] = on_states(reader, name)
        if item["value"] is not None:
            item["value"] = str(item["value"])
        out.append(item)
    return out


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("list", "fill"):
        print(__doc__)
        sys.exit(2)
    reader = PdfReader(sys.argv[2])
    fields = describe(reader)
    if not fields:
        raise SystemExit("This PDF has no fillable fields. To 'fill' a flat form, write text onto the page "
                         "(see SKILL.md: overlay with reportlab).")
    if sys.argv[1] == "list":
        print(json.dumps(fields, indent=2, default=str))
        return

    values = json.load(open(sys.argv[3]))
    out_path = sys.argv[4]
    by_name = {f["name"]: f for f in fields}
    errors, resolved = [], {}
    for name, v in values.items():
        f = by_name.get(name)
        if not f:
            errors.append(f"no field named {name!r}")
            continue
        if f["type"] == "checkbox":
            on = (f["options"] or ["Yes"])[0]
            resolved[name] = f"/{on}" if v is True or str(v).lstrip("/") == on else "/Off"
        elif f["type"] == "radio":
            if str(v).lstrip("/") not in f["options"]:
                errors.append(f"{name}: {v!r} is not one of {f['options']}")
            resolved[name] = f"/{str(v).lstrip('/')}"
        elif f["type"] == "choice":
            if f["options"] and str(v) not in [str(o) for o in f["options"]]:
                errors.append(f"{name}: {v!r} is not one of {f['options']}")
            resolved[name] = str(v)
        else:
            resolved[name] = "" if v is None else str(v)
    if errors:
        raise SystemExit("Nothing written:\n  " + "\n  ".join(errors))

    writer = PdfWriter(clone_from=reader)
    flatten = "--flatten" in sys.argv
    for page in writer.pages:
        writer.update_page_form_field_values(page, resolved, auto_regenerate=False, flatten=flatten)
    if not flatten:
        writer.set_need_appearances_writer(True)  # viewers redraw the filled fields
    with open(out_path, "wb") as fh:
        writer.write(fh)

    print(f"filled {len(resolved)} field(s) into {out_path}" + (" (flattened)" if flatten else ""))
    empty = [f["name"] for f in fields if f["required"] and str(resolved.get(f["name"], f["value"] or "")).strip().lstrip("/") in ("", "Off")]
    if empty:
        print("required fields still empty: " + ", ".join(empty))
        sys.exit(1)


if __name__ == "__main__":
    main()
