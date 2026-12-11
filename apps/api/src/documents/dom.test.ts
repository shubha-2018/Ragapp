import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { DOMMatrixPolyfill, installPdfDomPolyfills } from "./extract/dom.js";

describe("DOMMatrix polyfill", () => {
  it("defaults to the identity matrix", () => {
    const m = new DOMMatrixPolyfill();
    assert.deepEqual(m.toArray(), [1, 0, 0, 1, 0, 0]);
    assert.equal(m.isIdentity, true);
  });

  it("accepts the 6-value form pdf.js uses", () => {
    const m = new DOMMatrixPolyfill([2, 0, 0, 3, 10, 20]);
    assert.equal(m.a, 2);
    assert.equal(m.d, 3);
    assert.equal(m.e, 10);
    assert.equal(m.f, 20);
    assert.equal(m.isIdentity, false);
  });

  it("multiplies, translates and inverts", () => {
    const scaled = new DOMMatrixPolyfill([2, 0, 0, 2, 0, 0]);
    const moved = scaled.translate(5, 7);
    assert.deepEqual(moved.toArray(), [2, 0, 0, 2, 10, 14]);

    const back = moved.invert();
    const point = moved.transformPoint({ x: 1, y: 1 });
    const roundTrip = back.transformPoint({ x: point.x, y: point.y });
    assert.ok(Math.abs(roundTrip.x - 1) < 1e-9);
    assert.ok(Math.abs(roundTrip.y - 1) < 1e-9);
  });

  it("installs itself as a global only when missing", () => {
    installPdfDomPolyfills();
    assert.equal(
      (globalThis as unknown as Record<string, unknown>).DOMMatrix,
      DOMMatrixPolyfill,
    );
  });
});
