import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { parse as parseCsv } from "csv-parse/sync";
import type { CheckContext, PermissionRecord, SubagentRecord } from "./types";

/** Builds the helpers a check uses. snapshotDir(n) is where outputs were copied after turn n. */
export function makeContext(opts: {
  outputsDir: string;
  uploadsDir: string;
  expected: Record<string, unknown>;
  snapshotDir: (turn: number) => string;
  permissions?: PermissionRecord[];
  subagents?: SubagentRecord[] | null;
}): CheckContext {
  const abs = (rel: string, base = opts.outputsDir) => path.join(base, rel);
  const readBytes = async (rel: string, base?: string) => readFile(abs(rel, base)).catch(() => null);
  const readText = async (rel: string, base?: string) => (await readBytes(rel, base))?.toString("utf8") ?? "";

  const zip = async (rel: string) => {
    const bytes = await readBytes(rel);
    if (!bytes) return null;
    try {
      const z = await JSZip.loadAsync(bytes);
      const out = new Map<string, string>();
      for (const name of Object.keys(z.files)) {
        const f = z.files[name]!;
        if (!f.dir && /\.(xml|rels)$/.test(name)) out.set(name, await f.async("string"));
      }
      return out;
    } catch {
      return null;
    }
  };

  return {
    expected: opts.expected,
    outputsDir: opts.outputsDir,
    uploadsDir: opts.uploadsDir,
    exists: async (rel) => (await readBytes(rel)) !== null,
    readText: (rel) => readText(rel),
    readBytes: (rel) => readBytes(rel),
    list: () => listFiles(opts.outputsDir),
    csv: async (rel) => {
      const text = await readText(rel);
      if (!text.trim()) return null;
      try {
        return parseCsv(text.replace(/^\uFEFF/, ""), {
          columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()),
          skip_empty_lines: true,
          trim: true,
        }) as Record<string, string>[];
      } catch {
        return null;
      }
    },
    zip,
    officeText: async (rel) => {
      const z = await zip(rel);
      if (!z) return "";
      const parts = [...z.entries()]
        .filter(([n]) => /^(word\/document|ppt\/slides\/slide\d+)\.xml$/.test(n))
        .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
        .map(([, xml]) => xmlText(xml));
      return parts.join("\n");
    },
    turnText: (turn, rel) => readText(rel, opts.snapshotDir(turn)),
    permissions: opts.permissions ?? [],
    subagents: opts.subagents === undefined ? null : opts.subagents,
  };
}

/** Visible text from Office XML: paragraph breaks kept, tags removed, entities decoded. */
export function xmlText(xml: string): string {
  return xml
    .replace(/<\/(w|a):p>/g, "\n")
    .replace(/<(w:tab|w:br|a:br)\b[^>]*\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, rel)));
    else out.push(rel);
  }
  return out.sort();
}

/** Numbers in text, with thousands separators removed: "$1,234.50" → 1234.5. */
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ""))).filter(Number.isFinite);
}

/** Markdown section bodies keyed by heading text (any level). */
export function mdSections(md: string): Map<string, string> {
  const out = new Map<string, string>();
  let current: string | null = null;
  let buf: string[] = [];
  const flush = () => current !== null && out.set(current, buf.join("\n").trim());
  for (const line of md.split("\n")) {
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      current = h[1]!;
      buf = [];
    } else buf.push(line);
  }
  flush();
  return out;
}

/** Rows of the first markdown table, as objects keyed by lower-cased header. */
export function mdTable(md: string): Record<string, string>[] {
  const lines = md.split("\n").map((l) => l.trim());
  const start = lines.findIndex((l, i) => l.startsWith("|") && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? ""));
  if (start < 0) return [];
  const cells = (l: string) => l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const head = cells(lines[start]!).map((h) => h.toLowerCase());
  const rows: Record<string, string>[] = [];
  for (let i = start + 2; i < lines.length && lines[i]!.startsWith("|"); i++) {
    const c = cells(lines[i]!);
    rows.push(Object.fromEntries(head.map((h, j) => [h, c[j] ?? ""])));
  }
  return rows;
}
