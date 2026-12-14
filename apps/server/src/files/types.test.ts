import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectType, previewKind, sanitizeName, uniqueName } from "./types";

describe("sanitizeName", () => {
  it("keeps readable names and strips paths and odd characters", () => {
    expect(sanitizeName("Q3 revenue model.xlsx")).toBe("Q3 revenue model.xlsx");
    expect(sanitizeName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeName("C:\\Users\\me\\notes.md")).toBe("notes.md");
    expect(sanitizeName("bad<>:\"|?*name.txt")).toBe("bad_______name.txt");
    expect(sanitizeName(".hidden")).toBe("hidden");
    expect(sanitizeName("Résumé – 2026.pdf")).toBe("Résumé _ 2026.pdf");
    expect(sanitizeName("")).toBe("file");
    expect(sanitizeName("x".repeat(300) + ".csv").length).toBe(120);
  });
});

describe("uniqueName", () => {
  it("adds a number when taken", () => {
    expect(uniqueName("a.csv", new Set())).toBe("a.csv");
    expect(uniqueName("a.csv", new Set(["a.csv", "a (2).csv"]))).toBe("a (3).csv");
  });
});

describe("detectType", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sf-type-"));
  const file = async (name: string, data: string | Buffer) => {
    const p = path.join(dir, name);
    await writeFile(p, data);
    return detectType(p, name);
  };

  it("trusts magic bytes over the extension", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    expect(await file("photo.png", png)).toBe("image/png");
    expect(await file("not-really.pdf", Buffer.from("MZ\x90\x00\x03\x00\x00\x00binary", "binary"))).not.toBe("application/pdf");
  });

  it("uses the extension for text formats", async () => {
    expect(await file("data.csv", "a,b\n1,2\n")).toBe("text/csv");
    expect(await file("notes.md", "# hi")).toBe("text/markdown");
    expect(await file("mystery.bin", "???")).toBe("application/octet-stream");
  });

  it("knows which types can be previewed", () => {
    expect(previewKind("image/png")).toBe("inline");
    expect(previewKind("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("pdf");
    expect(previewKind("text/html")).toBe("none");
    expect(previewKind("application/octet-stream")).toBe("none");
  });
});
