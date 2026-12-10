import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeCitations } from "./citations.js";

describe("sanitizeCitations", () => {
  it("keeps only citations that point at real sources", () => {
    const result = sanitizeCitations("Rule [1] applies. Also see [2] and [9] here.", 2);
    assert.ok(result.text.includes("[1]"));
    assert.ok(result.text.includes("[2]"));
    assert.ok(!result.text.includes("[9]"));
    assert.deepEqual(result.cited, [1, 2]);
  });

  it("removes all citations when none are valid", () => {
    const result = sanitizeCitations("The answer is [4] not [7].", 2);
    assert.ok(!result.text.includes("["));
    assert.deepEqual(result.cited, []);
  });

  it("preserves a valid subset of a list", () => {
    const result = sanitizeCitations("See [1, 2, 99].", 2);
    assert.ok(result.text.includes("[1, 2]"));
    assert.deepEqual(result.cited, [1, 2]);
  });
});
