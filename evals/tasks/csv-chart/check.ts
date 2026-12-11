import { numbersIn } from "../../src/context";
import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const top3 = ctx.expected.top3 as [string, number][];
  const png = await ctx.readBytes("revenue_by_region.png");
  const isPng = !!png && png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const summary = await ctx.readText("summary.md");
  const positions = top3.map(([region]) => summary.search(new RegExp(`\\b${region}\\b`)));
  const nums = numbersIn(summary);
  return [
    { name: "chart is a real PNG", pass: isPng && png.length > 5_000, detail: png ? `${png.length} bytes` : "missing" },
    { name: "summary lists top 3 regions", pass: positions.every((p) => p >= 0) },
    { name: "top 3 in the right order", pass: positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1]!)) },
    {
      name: "totals are correct",
      pass: top3.every(([, total]) => nums.some((n) => Math.abs(n - total) < 1)),
      detail: `expected ${top3.map(([r, t]) => `${r} ${t}`).join(", ")}`,
    },
  ];
};
export default check;
