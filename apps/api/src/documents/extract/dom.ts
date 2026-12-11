/**
 * Minimal DOM geometry polyfills for pdf.js on plain Node.
 *
 * pdf.js 5's legacy build evaluates `const SCALE_MATRIX = new DOMMatrix()` at
 * module scope, so importing it throws `DOMMatrix is not defined` on a machine
 * without DOM globals - even when the only thing we call is `getTextContent()`.
 * pdf.js can polyfill itself from the optional native `@napi-rs/canvas`
 * package, but that package is installed per-platform and is missing on
 * serverless Linux builders, so we cannot rely on it.
 *
 * Text extraction never rasterises anything, so a pure-JS affine matrix that
 * implements the handful of DOMMatrix methods pdf.js touches is enough. No
 * canvas, no native binary, no extra dependency.
 */

type Matrix2D = [number, number, number, number, number, number];

const IDENTITY: Matrix2D = [1, 0, 0, 1, 0, 0];

function multiply(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function invert(m: Matrix2D): Matrix2D {
  const det = m[0] * m[3] - m[1] * m[2];
  if (det === 0) return IDENTITY;
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

function toMatrix2D(init: unknown): Matrix2D {
  if (init instanceof DOMMatrixPolyfill) return [...init.toArray()] as Matrix2D;
  if (Array.isArray(init)) {
    if (init.length === 6) {
      return init.map((n) => Number(n) || 0) as Matrix2D;
    }
    if (init.length === 16) {
      // Column-major 4x4; keep the 2D part.
      return [
        Number(init[0]) || 0,
        Number(init[1]) || 0,
        Number(init[4]) || 0,
        Number(init[5]) || 0,
        Number(init[12]) || 0,
        Number(init[13]) || 0,
      ];
    }
  }
  return [...IDENTITY] as Matrix2D;
}

/** The subset of `DOMMatrix` used by pdf.js text extraction. */
export class DOMMatrixPolyfill {
  readonly is2D = true;
  readonly isIdentity: boolean;

  constructor(init?: unknown) {
    const [a, b, c, d, e, f] = toMatrix2D(init);
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
    this.isIdentity =
      a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0;
  }

  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;

  get m11(): number {
    return this.a;
  }
  get m12(): number {
    return this.b;
  }
  get m21(): number {
    return this.c;
  }
  get m22(): number {
    return this.d;
  }
  get m41(): number {
    return this.e;
  }
  get m42(): number {
    return this.f;
  }

  toArray(): Matrix2D {
    return [this.a, this.b, this.c, this.d, this.e, this.f];
  }

  toString(): string {
    return `matrix(${this.toArray().join(", ")})`;
  }

  multiply(other: DOMMatrixPolyfill): DOMMatrixPolyfill {
    return new DOMMatrixPolyfill(multiply(this.toArray(), other.toArray()));
  }

  preMultiply(other: DOMMatrixPolyfill): DOMMatrixPolyfill {
    return new DOMMatrixPolyfill(multiply(other.toArray(), this.toArray()));
  }

  multiplySelf(other: DOMMatrixPolyfill): this {
    return this.assign(multiply(this.toArray(), other.toArray()));
  }

  preMultiplySelf(other: DOMMatrixPolyfill): this {
    return this.assign(multiply(other.toArray(), this.toArray()));
  }

  translate(tx = 0, ty = 0): DOMMatrixPolyfill {
    return this.multiply(new DOMMatrixPolyfill([1, 0, 0, 1, tx, ty]));
  }

  translateSelf(tx = 0, ty = 0): this {
    return this.multiplySelf(new DOMMatrixPolyfill([1, 0, 0, 1, tx, ty]));
  }

  scale(sx = 1, sy = sx): DOMMatrixPolyfill {
    return this.multiply(new DOMMatrixPolyfill([sx, 0, 0, sy, 0, 0]));
  }

  scaleSelf(sx = 1, sy = sx): this {
    return this.multiplySelf(new DOMMatrixPolyfill([sx, 0, 0, sy, 0, 0]));
  }

  invert(): DOMMatrixPolyfill {
    return new DOMMatrixPolyfill(invert(this.toArray()));
  }

  invertSelf(): this {
    return this.assign(invert(this.toArray()));
  }

  transformPoint(point: { x?: number; y?: number } = {}): {
    x: number;
    y: number;
    z: number;
    w: number;
  } {
    const x = point.x ?? 0;
    const y = point.y ?? 0;
    return {
      x: x * this.a + y * this.c + this.e,
      y: x * this.b + y * this.d + this.f,
      z: 0,
      w: 1,
    };
  }

  private assign(m: Matrix2D): this {
    this.a = m[0];
    this.b = m[1];
    this.c = m[2];
    this.d = m[3];
    this.e = m[4];
    this.f = m[5];
    return this;
  }
}

/**
 * Install the globals pdf.js needs before it is imported. Safe to call more
 * than once, and a no-op when the runtime already provides them (browsers,
 * or Node with `@napi-rs/canvas` installed).
 */
export function installPdfDomPolyfills(): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  if (typeof globals.DOMMatrix === "undefined") {
    globals.DOMMatrix = DOMMatrixPolyfill;
  }
}
