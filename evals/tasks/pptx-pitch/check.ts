import { pptxSlides } from "../../src/office";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const exp = ctx.expected as { min_slides: number; max_slides: number; facts: string[]; min_notes_share: number };
  const z = await ctx.zip("tidewell_pitch.pptx");
  if (!z?.get("ppt/presentation.xml")) return [{ name: "deck opens", pass: false, detail: "missing or not a valid pptx" }];
  const slides = pptxSlides(z);
  const overflow = slides.flatMap((s) => s.overflows.map((o) => `slide ${s.index}: "${o.text}" needs ${o.need} in, has ${o.room} in`));
  const notes = slides.filter((s) => s.hasNotes).length;
  const text = await ctx.officeText("tidewell_pitch.pptx");
  return [
    { name: "deck opens", pass: true },
    { name: `${exp.min_slides}-${exp.max_slides} slides`, pass: slides.length >= exp.min_slides && slides.length <= exp.max_slides, detail: `${slides.length} slides` },
    { name: "no text box overflows", pass: overflow.length === 0, detail: overflow.slice(0, 3).join("; ") || undefined },
    { name: "has a native chart", pass: slides.some((s) => s.hasChart) },
    { name: "speaker notes on most slides", pass: notes / Math.max(1, slides.length) >= exp.min_notes_share, detail: `${notes}/${slides.length}` },
    { name: "no crowded slides (over 90 words)", pass: slides.every((s) => s.words <= 90), detail: slides.filter((s) => s.words > 90).map((s) => `slide ${s.index}: ${s.words}`).join(", ") || undefined },
    { name: "key numbers from the brief", pass: exp.facts.every((f) => text.includes(f)), detail: exp.facts.filter((f) => !text.includes(f)).join(", ") || undefined },
  ];
};
export default check;
