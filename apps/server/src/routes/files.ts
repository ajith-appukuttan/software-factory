import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ListFilesRes, UploadRes } from "@sf/shared";
import type { PdfConverter } from "../files/convert";
import { FileStore, MAX_UPLOAD_BYTES, type FileRecord } from "../files/store";
import type { SessionService } from "../sessions/service";

const MAX_FILES_PER_REQUEST = 10;

/** Headers for serving any user or agent file: never sniffed, never run as a page from our origin. */
function safeHeaders(reply: FastifyReply, rec: FileRecord, inline: boolean) {
  const encoded = encodeURIComponent(rec.name);
  reply.header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`);
  reply.header("X-Content-Type-Options", "nosniff");
  // A sandboxed document can't run scripts or reach our cookies, even if it's HTML or SVG.
  reply.header("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'");
  reply.header("Cache-Control", "private, max-age=3600");
}

export function fileRoutes(app: FastifyInstance, deps: { sessions: SessionService; files: FileStore; converter: PdfConverter }) {
  const { sessions, files, converter } = deps;
  type P = { Params: { id: string } };
  type PF = { Params: { id: string; fileId: string }; Querystring: { inline?: string } };

  app.post<P>("/sessions/:id/uploads", async (req, reply) => {
    await sessions.require(req.userId, req.params.id);
    const saved: { tmpPath: string; name: string; size: number }[] = [];
    try {
      for await (const part of req.files({ limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_FILES_PER_REQUEST } })) {
        const tmpPath = await files.tmpPath(req.params.id);
        await pipeline(part.file, createWriteStream(tmpPath));
        if (part.file.truncated) {
          await unlink(tmpPath).catch(() => {});
          return reply.code(413).send({ error: { code: "too_large", message: `${part.filename} is larger than 100 MB.` } });
        }
        saved.push({ tmpPath, name: part.filename || "file", size: part.file.bytesRead });
      }
    } catch (err) {
      await Promise.all(saved.map((s) => unlink(s.tmpPath).catch(() => {})));
      throw err;
    }
    if (saved.length === 0) return reply.code(400).send({ error: { code: "invalid_request", message: "No files in the upload." } });
    const items = await sessions.addUploads(req.userId, req.params.id, saved);
    return reply.code(201).send({ items } satisfies UploadRes);
  });

  app.get<P>("/sessions/:id/files", async (req): Promise<ListFilesRes> => ({ items: await sessions.listFiles(req.userId, req.params.id) }));

  /** Download (default) or view inline (?inline=1, only for types the browser shows safely). */
  app.get<PF>("/sessions/:id/files/:fileId", async (req, reply) => {
    const rec = await sessions.file(req.userId, req.params.id, req.params.fileId);
    const inline = req.query.inline === "1" && rec.preview === "inline";
    safeHeaders(reply, rec, inline);
    // Markdown and other text show as plain text: the browser never renders them as pages.
    const type = inline && (rec.mime.startsWith("text/") || rec.mime === "application/json") ? "text/plain; charset=utf-8" : rec.mime;
    reply.type(inline ? type : "application/octet-stream");
    return reply.send(files.open(rec));
  });

  /** A PDF rendering of an Office file, for previewing. 503 if no converter is installed. */
  app.get<PF>("/sessions/:id/files/:fileId/preview.pdf", async (req, reply) => {
    const rec = await sessions.file(req.userId, req.params.id, req.params.fileId);
    if (rec.preview !== "pdf") return reply.code(404).send({ error: { code: "not_found", message: "No preview for this file type." } });
    if (!converter.available) return reply.code(503).send({ error: { code: "unavailable", message: "Previews of Office files need LibreOffice on the server." } });
    const pdf = await converter.pdfFor(rec);
    safeHeaders(reply, { ...rec, name: `${rec.name}.pdf` }, true);
    reply.type("application/pdf");
    const { createReadStream } = await import("node:fs");
    return reply.send(createReadStream(pdf));
  });
}

export { FileStore };
