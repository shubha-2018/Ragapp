export interface Embedder {
  /** Stable id stored alongside every vector; changing it requires re-ingest. */
  readonly id: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}
