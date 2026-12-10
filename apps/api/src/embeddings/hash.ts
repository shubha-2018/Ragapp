import type { Embedder } from "./types.js";

const DIMENSIONS = 384;

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Deterministic, dependency-free fallback embedder. It is a signed hashing
 * bag-of-words with bigrams: useful for tests, CI and very small hosts, but
 * much weaker at paraphrases than the local MiniLM model. It is never mixed
 * with MiniLM vectors because the model id is stored per chunk.
 */
export const hashEmbedder: Embedder = {
  id: "hash:fv1a-384-v1",
  dimensions: DIMENSIONS,
  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => {
      const vector = new Float32Array(DIMENSIONS);
      const tokens = tokenize(text);

      const add = (token: string, weight: number) => {
        const hash = fnv1a(token);
        const index = hash % DIMENSIONS;
        const sign = (hash & 0x80000000) === 0 ? 1 : -1;
        vector[index] = (vector[index] ?? 0) + sign * weight;
      };

      for (let index = 0; index < tokens.length; index += 1) {
        add(tokens[index]!, 1);
        if (index + 1 < tokens.length) add(`${tokens[index]} ${tokens[index + 1]}`, 1.6);
      }

      let norm = 0;
      for (const value of vector) norm += value * value;
      norm = Math.sqrt(norm);
      if (norm > 0) {
        for (let index = 0; index < vector.length; index += 1) {
          vector[index] = (vector[index] ?? 0) / norm;
        }
      }
      return vector;
    });
  },
};
