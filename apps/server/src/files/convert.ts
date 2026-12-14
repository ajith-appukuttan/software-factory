import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FileRecord } from "./store";

/**
 * Converts Office files to PDF for previewing, with LibreOffice, one at a time.
 *
 * Security: this parses files that may come from strangers. It runs LibreOffice with no profile
 * from any user, in a throwaway folder, with a time limit. In production, run conversions inside a
 * sandbox container instead (see docs/stages/08-files.md).
 */
export class PdfConverter {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly soffice: string | null;

  constructor(soffice = process.env.SOFFICE_PATH) {
    this.soffice = soffice ?? findOnPath(["soffice", "libreoffice"]);
  }

  get available() {
    return this.soffice !== null;
  }

  /** Path of the cached PDF for a file, converting it first if needed. */
  pdfFor(rec: FileRecord): Promise<string> {
    const out = `${rec.storagePath}.preview.pdf`;
    const job = this.queue.catch(() => {}).then(async () => {
      if (await stat(out).then(() => true, () => false)) return out;
      if (!this.soffice) throw new Error("No converter available (install LibreOffice or set SOFFICE_PATH).");
      const work = await mkdtemp(path.join(os.tmpdir(), "sf-convert-"));
      try {
        const ext = path.extname(rec.name) || ".bin";
        const input = path.join(work, `input${ext}`);
        await copyFile(rec.storagePath, input);
        const profile = path.join(work, "profile");
        await mkdir(profile);
        await run(this.soffice, [`-env:UserInstallation=file://${profile}`, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", work, input], 90_000);
        await rename(path.join(work, "input.pdf"), out);
        return out;
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    });
    this.queue = job;
    return job;
  }
}

function run(cmd: string, args: string[], timeout: number) {
  return new Promise<void>((resolve, reject) => {
    execFile(cmd, args, { timeout, env: { PATH: process.env.PATH, HOME: os.tmpdir() } }, (err) => (err ? reject(err) : resolve()));
  });
}

function findOnPath(names: string[]): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (existsSync(p)) return p;
    }
  }
  for (const p of ["/Applications/LibreOffice.app/Contents/MacOS/soffice"]) if (existsSync(p)) return p;
  return null;
}
