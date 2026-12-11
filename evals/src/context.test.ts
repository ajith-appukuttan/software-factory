import { describe, expect, it } from "vitest";
import { mdSections, mdTable, numbersIn, xmlText } from "./context";

describe("helpers", () => {
  it("numbersIn strips separators and currency", () => {
    expect(numbersIn("West: $408,079 and 1.5% then -25°C")).toEqual([408079, 1.5, -25]);
  });
  it("mdSections splits by heading", () => {
    const s = mdSections("# T\n\n## A\nx\n\n## B\ny\n");
    expect(s.get("A")).toBe("x");
    expect(s.get("B")).toBe("y");
  });
  it("mdTable parses the first table", () => {
    expect(mdTable("intro\n\n| Task | Owner |\n|---|---|\n| Book | Priya |\n\nafter")).toEqual([{ task: "Book", owner: "Priya" }]);
  });
  it("xmlText keeps paragraphs and decodes entities", () => {
    expect(xmlText("<w:p><w:r><w:t>A &amp; B</w:t></w:r></w:p><w:p><w:t>C</w:t></w:p>")).toBe("A & B\nC\n");
  });
});
