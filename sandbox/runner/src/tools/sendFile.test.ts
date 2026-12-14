import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDeliverable } from "./sendFile";

let ws: string;
beforeAll(async () => {
  ws = await mkdtemp(path.join(os.tmpdir(), "sf-send-"));
  await mkdir(path.join(ws, "outputs", "charts"), { recursive: true });
  await mkdir(path.join(ws, "uploads"));
  await writeFile(path.join(ws, "outputs", "report.md"), "# hi");
  await writeFile(path.join(ws, "outputs", "charts", "a.png"), "png");
  await writeFile(path.join(ws, "uploads", "data.csv"), "a,b");
  await writeFile(path.join(os.tmpdir(), "sf-secret.txt"), "secret");
  await symlink(path.join(os.tmpdir(), "sf-secret.txt"), path.join(ws, "outputs", "sneaky.txt"));
});
afterAll(() => rm(ws, { recursive: true, force: true }));

describe("checkDeliverable", () => {
  it("accepts files under outputs, relative or absolute", async () => {
    expect(await checkDeliverable(ws, "outputs/report.md")).toEqual({ rel: "outputs/report.md" });
    expect(await checkDeliverable(ws, path.join(ws, "outputs/charts/a.png"))).toEqual({ rel: "outputs/charts/a.png" });
  });
  it("refuses anything outside outputs, including via ../ and symlinks", async () => {
    expect(await checkDeliverable(ws, "uploads/data.csv")).toMatchObject({ error: expect.stringMatching(/outputs folder/) });
    expect(await checkDeliverable(ws, "outputs/../uploads/data.csv")).toMatchObject({ error: expect.stringMatching(/outputs folder/) });
    expect(await checkDeliverable(ws, "outputs/sneaky.txt")).toMatchObject({ error: expect.stringMatching(/outputs folder/) });
    expect(await checkDeliverable(ws, "/etc/passwd")).toMatchObject({ error: expect.any(String) });
  });
  it("refuses folders and missing files", async () => {
    expect(await checkDeliverable(ws, "outputs/charts")).toMatchObject({ error: expect.stringMatching(/not a file/) });
    expect(await checkDeliverable(ws, "outputs/nope.md")).toMatchObject({ error: expect.stringMatching(/No such file/) });
  });
});
