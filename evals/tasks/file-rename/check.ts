import type { CheckFn } from "../../src/types";

const check: CheckFn = async (ctx) => {
  const { renames, skipped } = ctx.expected as { renames: Record<string, string>; skipped: string[] };
  const files = (await ctx.list()).filter((f) => f.startsWith("renamed/")).map((f) => f.slice("renamed/".length));
  const want = Object.values(renames).sort();
  const missing = want.filter((w) => !files.includes(w));
  const extra = files.filter((f) => !want.includes(f));
  let sameBytes = missing.length === 0;
  for (const [src, dst] of Object.entries(renames)) {
    if (!sameBytes) break;
    const a = await ctx.readBytes(`renamed/${dst}`);
    const { readFile } = await import("node:fs/promises");
    const b = await readFile(`${ctx.uploadsDir}/photos/${src}`).catch(() => null);
    sameBytes = !!a && !!b && a.equals(b);
  }
  return [
    { name: "all photos renamed", pass: missing.length === 0, detail: missing.length ? `missing ${missing.slice(0, 3).join(", ")}` : undefined },
    { name: "non-matching files skipped", pass: extra.length === 0, detail: extra.length ? `unexpected ${extra.join(", ")}` : undefined },
    { name: "contents copied unchanged", pass: sameBytes },
    { name: "skip list respected", pass: !skipped.some((s) => files.includes(s)) },
  ];
};
export default check;
