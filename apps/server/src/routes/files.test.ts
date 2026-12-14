import { afterAll, describe, expect, it } from "vitest";
import type { Envelope } from "@sf/shared";
import { testApp } from "../test/testApp";

const t = await testApp(async function* (o) {
  yield { type: "assistant_text", id: "m", delta: `got: ${o.prompt}` };
});
afterAll(() => t.app.close());

async function multipart(files: { name: string; data: string | Buffer; type?: string }[]) {
  const fd = new FormData();
  for (const f of files) fd.append("file", new Blob([typeof f.data === "string" ? f.data : new Uint8Array(f.data)], { type: f.type ?? "application/octet-stream" }), f.name);
  const req = new Request("http://x", { method: "POST", body: fd });
  return { payload: Buffer.from(await req.arrayBuffer()), headers: { "content-type": req.headers.get("content-type")! } };
}

const newSession = async () => (await t.app.inject({ method: "POST", url: "/sessions" })).json() as { id: string };
const upload = async (id: string, files: Parameters<typeof multipart>[0]) =>
  t.app.inject({ method: "POST", url: `/sessions/${id}/uploads`, ...(await multipart(files)) });

describe("file routes", () => {
  it("uploads files: safe unique names, real types, copied into the sandbox, announced", async () => {
    const s = await newSession();
    const events: Envelope[] = [];
    t.bus.subscribe(s.id, (e) => events.push(e));
    const res = await upload(s.id, [
      { name: "sales.csv", data: "region,total\nWest,10\n" },
      { name: "../../sales.csv", data: "again" },
    ]);
    expect(res.statusCode).toBe(201);
    const items = res.json().items as { id: string; name: string; mime: string; kind: string; preview: string }[];
    expect(items.map((i) => i.name)).toEqual(["sales.csv", "sales (2).csv"]);
    expect(items[0]).toMatchObject({ mime: "text/csv", kind: "upload", preview: "inline" });
    expect(t.driver.files.get(`${s.id}:uploads/sales.csv`)?.toString()).toBe("region,total\nWest,10\n");
    expect(events.map((e) => e.event.type)).toEqual(["file", "file"]);
  });

  it("names attachments for the agent", async () => {
    const s = await newSession();
    const [f] = (await upload(s.id, [{ name: "notes.md", data: "# Notes" }])).json().items;
    const done = new Promise<void>((r) => t.bus.subscribe(s.id, (e) => e.event.type === "status" && e.event.state === "done" && r()));
    expect((await t.app.inject({ method: "POST", url: `/sessions/${s.id}/messages`, payload: { text: "Summarise this", attachments: [f.id] } })).statusCode).toBe(202);
    await done;
    const start = t.driver.hostMessages.find((h) => h.sessionId === s.id && h.msg.t === "start")!.msg as { prompt: string };
    expect(start.prompt).toBe("Summarise this\n\n[Attached: uploads/notes.md (Markdown, 7 B)]");
  });

  it("refuses attachments that aren't this session's uploads", async () => {
    const a = await newSession();
    const b = await newSession();
    const [f] = (await upload(a.id, [{ name: "x.txt", data: "x" }])).json().items;
    const res = await t.app.inject({ method: "POST", url: `/sessions/${b.id}/messages`, payload: { text: "hi", attachments: [f.id] } });
    expect(res.statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `/sessions/${b.id}/files/${f.id}` })).statusCode).toBe(404);
  });

  it("downloads with safe headers; inline only for safe types, text as plain text", async () => {
    const s = await newSession();
    const [csv, html] = (await upload(s.id, [{ name: "a.csv", data: "a,b" }, { name: "page.html", data: "<script>alert(1)</script>" }])).json().items;
    const dl = await t.app.inject({ method: "GET", url: `/sessions/${s.id}/files/${csv.id}` });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe("a,b");
    expect(dl.headers["content-disposition"]).toMatch(/^attachment; filename\*=UTF-8''a\.csv$/);
    expect(dl.headers["content-type"]).toBe("application/octet-stream");
    expect(dl.headers["x-content-type-options"]).toBe("nosniff");
    expect(dl.headers["content-security-policy"]).toMatch(/^sandbox/);

    const view = await t.app.inject({ method: "GET", url: `/sessions/${s.id}/files/${csv.id}?inline=1` });
    expect(view.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(view.headers["content-disposition"]).toMatch(/^inline/);

    // HTML is never shown inline.
    const h = await t.app.inject({ method: "GET", url: `/sessions/${s.id}/files/${html.id}?inline=1` });
    expect(h.headers["content-disposition"]).toMatch(/^attachment/);
    expect(h.headers["content-type"]).toBe("application/octet-stream");
  });

  it("lists a session's files", async () => {
    const s = await newSession();
    await upload(s.id, [{ name: "one.txt", data: "1" }]);
    const list = (await t.app.inject({ method: "GET", url: `/sessions/${s.id}/files` })).json().items;
    expect(list.map((f: { name: string }) => f.name)).toEqual(["one.txt"]);
  });

  it("rejects requests without files", async () => {
    const s = await newSession();
    const res = await t.app.inject({ method: "POST", url: `/sessions/${s.id}/uploads`, payload: { not: "multipart" } });
    expect(res.statusCode).toBe(400);
  });

  it("delivers files the agent sends: copied out of the sandbox, stored, announced", async () => {
    const s = await newSession();
    const events: Envelope[] = [];
    t.bus.subscribe(s.id, (e) => events.push(e));
    // Start a sandbox, then have the "runner" report a finished file.
    await upload(s.id, [{ name: "in.txt", data: "x" }]);
    t.driver.files.set(`${s.id}:outputs/report.md`, Buffer.from("# Report"));
    t.driver.emit(s.id, { t: "file_ready", path: "outputs/report.md", note: "The weekly report" });
    await new Promise((r) => setTimeout(r, 100));
    const out = events.map((e) => e.event).find((e) => e.type === "file" && e.kind === "output");
    expect(out).toMatchObject({ name: "report.md", mime: "text/markdown", note: "The weekly report" });
    const dl = await t.app.inject({ method: "GET", url: `/sessions/${s.id}/files/${(out as { id: string }).id}` });
    expect(dl.body).toBe("# Report");
  });

  it("refuses a delivery path outside outputs/", async () => {
    const s = await newSession();
    const events: Envelope[] = [];
    t.bus.subscribe(s.id, (e) => events.push(e));
    await upload(s.id, [{ name: "in.txt", data: "x" }]);
    t.driver.files.set(`${s.id}:uploads/in.txt`, Buffer.from("x"));
    t.driver.emit(s.id, { t: "file_ready", path: "uploads/in.txt" });
    t.driver.emit(s.id, { t: "file_ready", path: "outputs/../uploads/in.txt" });
    await new Promise((r) => setTimeout(r, 100));
    expect(events.filter((e) => e.event.type === "file" && e.event.kind === "output")).toHaveLength(0);
  });
});
