import { getDb } from "../db/index.js";
import { getEmbedder } from "../embeddings/index.js";
import { logger } from "../lib/logger.js";
import { deserializeVector, dot } from "./vector.js";

export interface RetrievedSource {
  id: string;
  documentId: string;
  title: string;
  filename: string;
  version: number;
  pageStart: number;
  pageEnd: number;
  section: string | null;
  content: string;
  excerpt: string;
  score: number;
  vectorScore: number;
  lexicalScore: number;
}

interface CandidateRow {
  id: string;
  document_id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  section: string | null;
  content: string;
  embedding: Buffer;
  title: string;
  filename: string;
  version: number;
}

export interface RetrievalResult {
  sources: RetrievedSource[];
  reason?: "no_documents" | "no_match" | "embedding_mismatch";
}

const TOP_CANDIDATES = 24;
const MAX_SOURCES = 6;
const MIN_SCORE = 0.16;
const MMR_LAMBDA = 0.72;

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how i if in into is it its of on or our that the their there these they this to was we were what when where which who why will with you your".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (token) => token.length >= 2 && !STOPWORDS.has(token),
  );
}

/**
 * Hybrid retrieval: dense cosine similarity for meaning, BM25 for exact names
 * and table values, followed by MMR so six chunks are not six copies of the
 * same paragraph.
 *
 * Vectors are compared in-process. That is honest for an MVP: it is O(n) per
 * query and caps out around tens of thousands of chunks. The interface is
 * deliberately narrow so this can become pgvector/Qdrant without touching the
 * rest of the app (see README).
 */
export async function retrieve(
  userId: string,
  query: string,
  options: { limit?: number } = {},
): Promise<RetrievalResult> {
  const db = getDb();
  const embedder = getEmbedder();
  const limit = options.limit ?? MAX_SOURCES;

  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, c.chunk_index, c.page_start, c.page_end, c.section,
              c.content, c.embedding, d.title, d.filename, d.version
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.user_id = ?
         AND d.user_id = ?
         AND d.is_current = 1
         AND d.status = 'ready'
         AND c.embedding_model = ?`,
    )
    .all(userId, userId, embedder.id) as CandidateRow[];

  if (rows.length === 0) {
    const anyReady = db
      .prepare(
        `SELECT COUNT(*) AS count FROM documents
         WHERE user_id = ? AND is_current = 1 AND status = 'ready'`,
      )
      .get(userId) as { count: number };

    return {
      sources: [],
      reason: anyReady.count > 0 ? "embedding_mismatch" : "no_documents",
    };
  }

  const queryVector = (await embedder.embed([query]))[0];
  if (!queryVector) return { sources: [], reason: "no_match" };

  const vectors = rows.map((row) => deserializeVector(row.embedding));
  const lexicalScores = bm25(query, rows.map((row) => row.content));
  const maxLexical = Math.max(0.0001, ...lexicalScores);

  const candidates = rows.map((row, index) => {
    const vectorScore = Math.max(0, dot(queryVector, vectors[index]!));
    const lexicalScore = (lexicalScores[index] ?? 0) / maxLexical;
    return {
      row,
      vector: vectors[index]!,
      vectorScore,
      lexicalScore,
      score: 0.72 * vectorScore + 0.28 * lexicalScore,
    };
  });

  const ranked = candidates
    .filter((candidate) => candidate.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_CANDIDATES);

  if (ranked.length === 0) return { sources: [], reason: "no_match" };

  // Maximal Marginal Relevance: relevance minus similarity to already-picked.
  const selected: typeof ranked = [];
  const pool = [...ranked];
  while (selected.length < limit && pool.length > 0) {
    let bestIndex = 0;
    let bestValue = -Infinity;

    for (let index = 0; index < pool.length; index += 1) {
      const candidate = pool[index]!;
      const redundancy = selected.length
        ? Math.max(...selected.map((picked) => dot(candidate.vector, picked.vector)))
        : 0;
      const value = MMR_LAMBDA * candidate.score - (1 - MMR_LAMBDA) * redundancy;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    }

    selected.push(pool.splice(bestIndex, 1)[0]!);
  }

  const sources = selected.map((candidate) => ({
    id: candidate.row.id,
    documentId: candidate.row.document_id,
    title: candidate.row.title,
    filename: candidate.row.filename,
    version: candidate.row.version,
    pageStart: candidate.row.page_start,
    pageEnd: candidate.row.page_end,
    section: candidate.row.section,
    content: candidate.row.content,
    excerpt: makeExcerpt(candidate.row.content),
    score: round(candidate.score),
    vectorScore: round(candidate.vectorScore),
    lexicalScore: round(candidate.lexicalScore),
  }));

  logger.debug("retrieval", {
    userId,
    chunks: rows.length,
    selected: sources.length,
    topScore: sources[0]?.score,
  });

  return { sources, reason: sources.length === 0 ? "no_match" : undefined };
}

function makeExcerpt(content: string): string {
  const flattened = content.replace(/\s+/g, " ").trim();
  return flattened.length > 700 ? `${flattened.slice(0, 700)}…` : flattened;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Small BM25 implementation over the user's chunks. */
export function bm25(query: string, documents: string[]): number[] {
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0 || documents.length === 0) return documents.map(() => 0);

  const tokenized = documents.map((document) => tokenize(document));
  const lengths = tokenized.map((tokens) => tokens.length);
  const averageLength = lengths.reduce((sum, length) => sum + length, 0) / documents.length || 1;
  const documentFrequency = new Map<string, number>();

  for (const term of terms) {
    let count = 0;
    for (const tokens of tokenized) {
      if (tokens.includes(term)) count += 1;
    }
    documentFrequency.set(term, count);
  }

  const k1 = 1.2;
  const b = 0.75;
  const total = documents.length;

  return tokenized.map((tokens, index) => {
    const frequencies = new Map<string, number>();
    for (const token of tokens) {
      if (terms.includes(token)) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }

    let score = 0;
    for (const term of terms) {
      const tf = frequencies.get(term) ?? 0;
      if (tf === 0) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const length = lengths[index] ?? averageLength;
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * length) / averageLength)));
    }
    return score;
  });
}
