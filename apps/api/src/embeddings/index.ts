import { env } from "../env.js";
import { hashEmbedder } from "./hash.js";
import { localEmbedder } from "./local.js";
import type { Embedder } from "./types.js";

let override: Embedder | null = null;

export function getEmbedder(): Embedder {
  if (override) return override;
  return env.EMBEDDINGS_PROVIDER === "hash" ? hashEmbedder : localEmbedder;
}

/** Used by tests to avoid downloading model weights. */
export function setEmbedderForTests(embedder: Embedder | null): void {
  override = embedder;
}
