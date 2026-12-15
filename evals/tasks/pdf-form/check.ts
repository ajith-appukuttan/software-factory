import { PDFCheckBox, PDFDocument, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField } from "pdf-lib";
import type { CheckFn } from "../../src/types";

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

const check: CheckFn = async (ctx) => {
  const exp = ctx.expected as { text: Record<string, string | string[]>; checked: Record<string, boolean>; choice: Record<string, string> };
  const bytes = await ctx.readBytes("leave_form_filled.pdf");
  if (!bytes) return [{ name: "filled form exists", pass: false, detail: "outputs/leave_form_filled.pdf is missing" }];
  let form;
  try {
    form = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getForm();
  } catch (err) {
    return [{ name: "filled form exists", pass: false, detail: `not a readable PDF: ${err instanceof Error ? err.message : err}` }];
  }
  const fields = new Map(form.getFields().map((f) => [f.getName(), f]));
  if (fields.size === 0) return [{ name: "filled form exists", pass: true }, { name: "form is still editable", pass: false, detail: "no fields left (flattened?)" }];

  const wrongText: string[] = [];
  for (const [name, want] of Object.entries(exp.text)) {
    const f = fields.get(name);
    const got = f instanceof PDFTextField ? f.getText() ?? "" : "";
    const ok = (Array.isArray(want) ? want : [want]).some((w) => norm(got) === norm(w));
    if (!ok) wrongText.push(`${name}="${got}"`);
  }
  const wrongChecks = Object.entries(exp.checked).filter(([name, want]) => {
    const f = fields.get(name);
    return !(f instanceof PDFCheckBox) || f.isChecked() !== want;
  }).map(([n]) => n);
  const wrongChoice = Object.entries(exp.choice).filter(([name, want]) => {
    const f = fields.get(name);
    const got = f instanceof PDFDropdown || f instanceof PDFOptionList ? f.getSelected() : f instanceof PDFRadioGroup ? [f.getSelected() ?? ""] : [];
    return !got.some((g) => norm(g) === norm(want));
  }).map(([n]) => n);

  return [
    { name: "filled form exists", pass: true },
    { name: "form is still editable", pass: true },
    { name: "text fields filled correctly", pass: wrongText.length === 0, detail: wrongText.join(", ") || undefined },
    { name: "checkboxes set correctly", pass: wrongChecks.length === 0, detail: wrongChecks.join(", ") || undefined },
    { name: "leave type chosen", pass: wrongChoice.length === 0, detail: wrongChoice.join(", ") || undefined },
  ];
};
export default check;
