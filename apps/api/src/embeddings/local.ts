import type { Embedder } from "./types.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";

const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
const DIMENSIONS = 384;
const BATCH_SIZE = 16;

type Extractor = (
  texts: string[],
  options: Record<string, unknown>,
) => Promise<{ tolist(): unknown }>;

let extractorPromise: Promise<Extractor> | null = null;

async function getExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { env: hfEnv, pipeline } = await import("@huggingface/transformers");
      hfEnv.cacheDir = env.modelsDir;
      hfEnv.allowLocalModels = true;
      hfEnv.allowRemoteModels = true;
      logger.info("loading local embedding model (first run downloads ~90 MB)", {
        model: MODEL_ID,
        cache: env.modelsDir,
      });
      const pipe = await pipeline("feature-extraction", MODEL_ID, {
        dtype: "fp32",
      });
      logger.info("embedding model ready", { model: MODEL_ID });
      return pipe as unknown as Extractor;
    })().catch((error) => {
      extractorPromise = null;
      throw error;
    });
  }
  return extractorPromise;
}

/**
 * Runs all-MiniLM-L6-v2 locally with transformers.js. Document text never
 * leaves the API process, which is a deliberate privacy trade-off: ingest is a
 * little slower, but "my documents are private" is true by construction.
 */
export const localEmbedder: Embedder = {
  id: `local:${MODEL_ID}`,
  dimensions: DIMENSIONS,
  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const extractor = await getExtractor();
    const vectors: Float32Array[] = [];

    for (let start = 0; start < texts.length; start += BATCH_SIZE) {
      const batch = texts.slice(start, start + BATCH_SIZE);
      const output = await extractor(batch, { pooling: "mean", normalize: true });
      const rows = output.tolist() as number[][];
      for (const row of rows) {
        vectors.push(Float32Array.from(row));
      }
    }

    return vectors;
  },
};
