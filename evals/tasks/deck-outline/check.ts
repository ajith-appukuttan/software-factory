import { xmlText } from "../../src/context";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const { min_slides, max_slides, must_mention } = ctx.expected as { min_slides: number; max_slides: number; must_mention: string[] };
  const z = await ctx.zip("pitch.pptx");
  if (!z) return [{ name: "deck opens", pass: false, detail: "missing or not a valid pptx" }];
  const slides = [...z.entries()].filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map(([, xml]) => xml);
  // A slide has a title if it has a title placeholder with text, or (for decks built without placeholders) any text at all.
  const titled = slides.filter((xml) => {
    const title = /<p:ph type="(?:ctrTitle|title)"[^>]*\/>[\s\S]*?<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(xml);
    return title ? xmlText(title[1]!).trim().length > 0 : xmlText(xml).trim().length > 0;
  });
  const text = await ctx.officeText("pitch.pptx");
  return [
    { name: "deck opens", pass: true },
    { name: `${min_slides}-${max_slides} slides`, pass: slides.length >= min_slides && slides.length <= max_slides, detail: `${slides.length} slides` },
    { name: "every slide has a title", pass: titled.length === slides.length && slides.length > 0 },
    { name: "mentions product and the ask", pass: must_mention.every((m) => text.includes(m)), detail: must_mention.filter((m) => !text.includes(m)).join(", ") || undefined },
  ];
};
export default check;
