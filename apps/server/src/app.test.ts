import { afterAll, describe, expect, it } from "vitest";
import { HealthRes } from "@sf/shared";
import { buildApp } from "./app";

describe("GET /health", async () => {
  const app = await buildApp();
  afterAll(() => app.close());

  it("returns ok", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(HealthRes.parse(res.json()).ok).toBe(true);
  });
});
