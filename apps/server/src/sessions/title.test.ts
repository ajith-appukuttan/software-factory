import { describe, expect, it } from "vitest";
import { cleanTitle, modelTitler, provisionalTitle } from "./title";

describe("titles", () => {
  it("uses the first line, cut at a word", () => {
    expect(provisionalTitle("  Make a chart\nof sales  ")).toBe("Make a chart");
    expect(provisionalTitle("word ".repeat(30))).toMatch(/^(word ){10,}word…$/);
    expect(provisionalTitle("x".repeat(100))).toBe(`${"x".repeat(30)}…`);
  });

  it("cleans what the model sends back", () => {
    expect(cleanTitle('"Q3 sales summary."')).toBe("Q3 sales summary");
    expect(cleanTitle("Title: Board update\nmore")).toBe("Board update");
    expect(cleanTitle("**Weekly report**")).toBe("Weekly report");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(100))).toBeNull();
  });

  it("asks the Messages API with the fast model and the task text", async () => {
    let sent: { url: string; init: RequestInit } | undefined;
    const titler = modelTitler({
      apiKey: "k",
      model: "fast",
      baseUrl: "http://model/",
      fetch: (async (url: string, init: RequestInit) => {
        sent = { url, init };
        return new Response(JSON.stringify({ content: [{ type: "text", text: "Sales chart for Q3" }] }), { status: 200 });
      }) as typeof fetch,
    });
    expect(await titler("chart the Q3 sales")).toBe("Sales chart for Q3");
    expect(sent!.url).toBe("http://model/v1/messages");
    const body = JSON.parse(sent!.init.body as string);
    expect(body).toMatchObject({ model: "fast", max_tokens: 30 });
    expect(body.messages[0].content).toContain("chart the Q3 sales");
    expect((sent!.init.headers as Record<string, string>)["x-api-key"]).toBe("k");
  });
});
