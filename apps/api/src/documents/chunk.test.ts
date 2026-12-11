import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkDocument, splitSentences } from "./chunk.js";
import type { ExtractedDocument } from "./extract/types.js";

function documentWithLines(lines: { text: string; isTable?: boolean; cells?: string[] }[]): ExtractedDocument {
  return {
    pages: [
      {
        page: 1,
        width: 600,
        lines: lines.map((line, index) => ({
          page: 1,
          text: line.text,
          isTable: line.isTable ?? false,
          ...(line.cells ? { cells: line.cells } : {}),
        })),
      },
    ],
    pageCount: 1,
    text: lines.map((line) => line.text).join("\n"),
  };
}

describe("splitSentences", () => {
  it("splits on sentence boundaries", () => {
    assert.deepEqual(splitSentences("One. Two. Three.", 100), ["One.", "Two.", "Three."]);
  });

  it("keeps short inputs intact", () => {
    assert.deepEqual(splitSentences("Only one sentence.", 100), ["Only one sentence."]);
  });
});

describe("chunkDocument", () => {
  it("keeps a heading on its own line", () => {
    const document = documentWithLines([
      { text: "Acme Service Agreement" },
      { text: "Agreement between Acme Corp and Beta LLC." },
    ]);
    const chunks = chunkDocument(document, { minChars: 10 });
    assert.match(chunks[0]!.content, /^Acme Service Agreement\n/);
  });

  it("keeps table rows atomic and includes every row", () => {
    const document = documentWithLines([
      { text: "Service Agreement" },
      { text: "This agreement is between Acme Corp and Beta LLC. It governs the services." },
      { text: "Item | Description | Price", isTable: true, cells: ["Item", "Description", "Price"] },
      { text: "Widget | red | 10", isTable: true, cells: ["Widget", "red", "10"] },
      { text: "Gadget | blue | 20", isTable: true, cells: ["Gadget", "blue", "20"] },
      { text: "Gizmo | green | 30", isTable: true, cells: ["Gizmo", "green", "30"] },
    ]);

    const chunks = chunkDocument(document, { maxChars: 200, minChars: 10 });

    // Every row must appear intact in some chunk.
    const allText = chunks.map((chunk) => chunk.content).join("\n");
    assert.ok(allText.includes("Widget | red | 10"));
    assert.ok(allText.includes("Gadget | blue | 20"));
    assert.ok(allText.includes("Gizmo | green | 30"));

    // Every row must appear intact somewhere; no chunk may split a row in half.
    for (const row of ["Widget | red | 10", "Gadget | blue | 20", "Gizmo | green | 30"]) {
      assert.ok(chunks.some((chunk) => chunk.content.includes(row)));
    }
  });

  it("assigns page ranges to chunks", () => {
    const document = documentWithLines([
      { text: "Page one." },
      { text: "Second sentence on page one." },
    ]);
    const chunks = chunkDocument(document);
    assert.ok(chunks.length > 0);
    for (const chunk of chunks) {
      assert.equal(chunk.pageStart, 1);
      assert.equal(chunk.pageEnd, 1);
    }
  });

  it("does not lose headings", () => {
    const document = documentWithLines([
      { text: "Termination Rules" },
      { text: "All contracts must end with 30 days notice. This applies to all." },
    ]);
    const chunks = chunkDocument(document);
    const allText = chunks.map((chunk) => chunk.content).join(" ");
    assert.ok(allText.includes("Termination Rules"));
  });
});
