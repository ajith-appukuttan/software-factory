import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { FileInfo } from "@sf/shared";
import { detectType, previewKind } from "./types";

export interface FileRecord extends FileInfo {
  sessionId: string;
  /** Where the bytes live on the server. */
  storagePath: string;
}

export const MAX_UPLOAD_BYTES = 100 * 1024 ** 2;
export const MAX_SESSION_BYTES = 1024 ** 3;

const fileId = () => `f_${randomBytes(9).toString("base64url").replace(/[^A-Za-z0-9]/g, "x")}`;

/** Where file records are kept (SQLite in the server, memory in tests). */
export interface FileIndex {
  put(r: FileRecord): void;
  get(id: string): FileRecord | undefined;
  list(sessionId: string): FileRecord[];
  deleteSession(sessionId: string): void;
}

export class MemoryFileIndex implements FileIndex {
  private records = new Map<string, FileRecord>();
  put(r: FileRecord) {
    this.records.set(r.id, r);
  }
  get(id: string) {
    return this.records.get(id);
  }
  list(sessionId: string) {
    return [...this.records.values()].filter((r) => r.sessionId === sessionId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  deleteSession(sessionId: string) {
    for (const r of this.list(sessionId)) this.records.delete(r.id);
  }
}

/**
 * Files of every session: uploads and the agent's deliverables. Bytes live on disk under
 * root/<sessionId>/<fileId>, so they outlive the sandbox; records live in the index.
 */
export class FileStore {
  constructor(private readonly root: string, private readonly records: FileIndex = new MemoryFileIndex()) {}

  /** Moves a finished temporary file into the store and records it. */
  async add(opts: { sessionId: string; tmpPath: string; name: string; kind: "upload" | "output"; note?: string }): Promise<FileRecord> {
    const id = fileId();
    const dir = path.join(this.root, opts.sessionId);
    await mkdir(dir, { recursive: true });
    const storagePath = path.join(dir, id);
    await rename(opts.tmpPath, storagePath);
    const size = (await stat(storagePath)).size;
    const mime = await detectType(storagePath, opts.name);
    const rec: FileRecord = {
      id, sessionId: opts.sessionId, name: opts.name, mime, size, kind: opts.kind,
      ...(opts.note ? { note: opts.note } : {}),
      createdAt: new Date().toISOString(), preview: previewKind(mime), storagePath,
    };
    this.records.put(rec);
    return rec;
  }

  get(sessionId: string, id: string): FileRecord | undefined {
    const r = this.records.get(id);
    return r && r.sessionId === sessionId ? r : undefined;
  }

  list(sessionId: string): FileRecord[] {
    return this.records.list(sessionId);
  }

  bytesUsed(sessionId: string): number {
    return this.list(sessionId).reduce((s, r) => s + r.size, 0);
  }

  /** Names already used for this session's uploads (to avoid overwriting in the workspace). */
  uploadNames(sessionId: string): Set<string> {
    return new Set(this.list(sessionId).filter((r) => r.kind === "upload").map((r) => r.name));
  }

  open(rec: FileRecord) {
    return createReadStream(rec.storagePath);
  }

  /** Temporary file location inside the store's filesystem (so the final move is a rename). */
  async tmpPath(sessionId: string): Promise<string> {
    const dir = path.join(this.root, sessionId, ".tmp");
    await mkdir(dir, { recursive: true });
    return path.join(dir, `${Date.now()}-${randomBytes(6).toString("hex")}`);
  }

  async deleteSession(sessionId: string) {
    this.records.deleteSession(sessionId);
    await rm(path.join(this.root, sessionId), { recursive: true, force: true });
  }

  static toInfo(r: FileRecord): FileInfo {
    return {
      id: r.id, name: r.name, mime: r.mime, size: r.size, kind: r.kind, createdAt: r.createdAt, preview: r.preview,
      ...(r.note ? { note: r.note } : {}),
    };
  }
}
