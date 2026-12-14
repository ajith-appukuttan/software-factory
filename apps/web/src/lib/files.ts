/** Short, human name for a file type. */
export function typeLabel(mime: string, name = ""): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const byMime: Record<string, string> = {
    "application/pdf": "PDF",
    "text/csv": "CSV",
    "text/markdown": "Markdown",
    "text/plain": "Text",
    "application/json": "JSON",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
    "application/zip": "Zip",
  };
  if (byMime[mime]) return byMime[mime];
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("audio/")) return "Audio";
  if (mime.startsWith("video/")) return "Video";
  return ext ? ext.toUpperCase() : "File";
}

/** A few letters for a file badge: the extension if it has one, else the type. */
export function badgeLabel(mime: string, name: string): string {
  const ext = name.includes(".") ? name.split(".").pop()!.toUpperCase() : "";
  if (ext && ext.length <= 4) return ext;
  return typeLabel(mime, name).slice(0, 4).toUpperCase();
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

/** How the preview drawer should show a file. */
export type PreviewMode = "image" | "pdf" | "office" | "csv" | "markdown" | "text" | "audio" | "video" | "none";

export function previewMode(mime: string): PreviewMode {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/csv") return "csv";
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/plain" || mime === "application/json") return "text";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (/officedocument|msword|ms-excel|ms-powerpoint|opendocument|rtf/.test(mime)) return "office";
  return "none";
}

/** Small CSV parser: quoted fields, escaped quotes, CRLF. Stops after maxRows. */
export function parseCsv(text: string, maxRows = 500): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) return rows;
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
