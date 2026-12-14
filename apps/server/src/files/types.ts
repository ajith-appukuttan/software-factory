import { fileTypeFromFile } from "file-type";
import mime from "mime-types";
import path from "node:path";

/** Types the browser can show directly, safely (served with a sandboxing CSP). */
const INLINE = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/avif",
  "application/pdf",
  "text/plain", "text/csv", "text/markdown", "application/json",
  "audio/mpeg", "audio/wav", "audio/ogg", "video/mp4", "video/webm",
]);

/** Office formats we can preview by converting to PDF. */
const OFFICE = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
  "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation",
  "application/rtf",
]);

/** Text formats identified by extension (they have no magic bytes). */
const TEXT_EXT: Record<string, string> = {
  ".md": "text/markdown", ".markdown": "text/markdown", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
  ".txt": "text/plain", ".log": "text/plain", ".json": "application/json", ".html": "text/html", ".htm": "text/html",
  ".svg": "image/svg+xml", ".py": "text/plain", ".ts": "text/plain", ".js": "text/plain", ".yaml": "text/plain", ".yml": "text/plain",
};

/**
 * The file's real type: magic bytes first (an .exe renamed to .pdf is still an .exe),
 * then the extension for text formats, then a safe default.
 */
export async function detectType(file: string, name: string): Promise<string> {
  const sniffed = await fileTypeFromFile(file).catch(() => undefined);
  const ext = path.extname(name).toLowerCase();
  if (sniffed) {
    // file-type sees Office files as zip containers in some cases; trust the extension for those.
    if (sniffed.mime === "application/zip" && [".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(ext)) return mime.lookup(ext) || sniffed.mime;
    return sniffed.mime;
  }
  if (TEXT_EXT[ext]) return TEXT_EXT[ext];
  const byExt = mime.lookup(ext);
  // Without magic bytes, only trust the extension for text-like types.
  if (byExt && (byExt.startsWith("text/") || byExt === "application/json")) return byExt;
  return "application/octet-stream";
}

export function previewKind(mimeType: string): "inline" | "pdf" | "none" {
  if (INLINE.has(mimeType)) return "inline";
  if (OFFICE.has(mimeType)) return "pdf";
  return "none";
}

/**
 * Safe file name: letters (any language), digits, spaces and . _ - ( ) kept; anything else becomes _.
 * No leading dots, no path parts, at most 120 characters, extension kept.
 */
export function sanitizeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  let clean = base.normalize("NFC").replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/\s+/g, " ").replace(/^[.\s]+/, "").trim();
  if (!clean || /^_+$/.test(clean.replace(/\.[^.]*$/, ""))) clean = `file${path.extname(clean)}`;
  if (clean.length > 120) {
    const ext = path.extname(clean).slice(0, 12);
    clean = clean.slice(0, 120 - ext.length) + ext;
  }
  return clean;
}

/** "report.csv" → "report (2).csv" when taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!taken.has(n)) return n;
  }
}
