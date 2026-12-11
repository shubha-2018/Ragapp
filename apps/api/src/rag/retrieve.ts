import { all, one } from "../db/index.js";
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
  embedding: Buffer | Uint8Array;
  embedding_model: string;
  title: string;
  filename: string;
  version: number;
}

export interface RetrievalResult {
  sources: RetrievedSource[];
  weak?: boolean;
  reason?: "no_documents" | "no_match" | "embedding_mismatch";
}

const TOP_CANDIDATES = 24;
const MAX_SOURCES = 6;
const MIN_SCORE = 0.08;
const MMR_LAMBDA = 0.72;

/**
 * The hash embedder is a bag of hashed words, so its cosine similarity is a
 * weak signal (often 0.01-0.08 for a good match). The lexical score carries
 * most of the weight there. A real embedding model keeps the usual split.
 */
const HASH_WEIGHTS = { vector: 0.35, lexical: 0.65 };
const DENSE_WEIGHTS = { vector: 0.72, lexical: 0.28 };

const STOPWORDS = new Set(
  (
    "a am an and are as at be been being but by can could did do does doing done for from " +
    "give had has have he her him his how i if in into is it its just know like may me might " +
    "must my no not of on or our please should so some such tell than that the their there " +
    "these they then this to us want was we were what when where which who why will with " +
    "would yes you your show explain describe summarize summarise list find need"
  ).split(/\s+/),
);

const SYNONYM_GROUPS: string[][] = [
  ["study", "studied", "education", "educational", "degree", "university", "college", "school", "academic"],
  ["name", "named", "candidate", "applicant", "profile", "contact"],
  ["experience", "work", "worked", "employment", "job", "role", "position", "career", "professional"],
  ["skill", "skills", "technology", "technologies", "tech", "tool", "stack", "language", "framework", "proficiency"],
  ["salary", "compensation", "pay", "ctc", "package", "wage"],
  ["project", "projects", "build", "built", "building", "develop", "developed", "create", "created", "implement", "implemented"],
  ["email", "mail", "phone", "mobile", "address", "reach"],
  ["summary", "about", "overview", "introduction", "objective", "problem"],
  ["company", "employer", "organization", "organisation", "firm", "corp"],
  ["deadline", "due", "date", "timeline", "schedule"],
  ["submit", "submission", "submissions", "deliver", "deliverable", "deliverables"],
  ["requirement", "requirements", "require", "requires", "required"],
  [
    "terminate",
    "terminated",
    "terminating",
    "termination",
    "terminations",
    "cancel",
    "canceled",
    "cancelation",
    "cancellation",
    "end",
    "ended",
    "ending",
    "expire",
    "expired",
    "expiration",
    "expiry",
    "renew",
    "renewed",
    "renewal",
  ],
];

const SYNONYMS = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  const stems = [...new Set(group.map((word) => stem(word)))];
  for (const stemmed of stems) {
    SYNONYMS.set(stemmed, stems);
  }
}

/** Light suffix stripping so "studied", "studies" and "study" meet. */
export function stem(token: string): string {
  let value = token;

  if (value.length > 4 && (value.endsWith("ies") || value.endsWith("ied"))) {
    value = `${value.slice(0, -3)}y`;
  } else if (
    value.length > 5 &&
    (value.endsWith("ches") ||
      value.endsWith("shes") ||
      value.endsWith("sses") ||
      value.endsWith("xes") ||
      value.endsWith("zes") ||
      value.endsWith("ses"))
  ) {
    value = value.slice(0, -2);
  }

  if (
    value.length > 3 &&
    value.endsWith("s") &&
    !value.endsWith("ss") &&
    !value.endsWith("us") &&
    !value.endsWith("is")
  ) {
    value = value.slice(0, -1);
  }

  if (value.length > 5 && value.endsWith("ing")) {
    value = value.slice(0, -3);
  } else if (value.length > 4 && value.endsWith("ed")) {
    value = value.slice(0, -2);
  }

  return value;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token))
    .map(stem);
}

/** Query-side expansion: one synonym in the question matches its family. */
export function expandQuery(query: string): string[] {
  const base = tokenize(query);
  const expanded = new Set(base);
  for (const token of base) {
    for (const synonym of SYNONYMS.get(token) ?? []) expanded.add(synonym);
  }
  return [...expanded];
}

export function tokenMatches(token: string, term: string): boolean {
  if (token === term) return true;
  if (term.length >= 4 && token.startsWith(term)) return true;
  if (token.length >= 4 && term.startsWith(token)) return true;
  return false;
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
 *
 * If nothing clears the score floor (common with the dependency-free hash
 * embedder, whose cosines are tiny), the reader still gets the opening
 * passages of their documents instead of a dead end.
 */
export async function retrieve(
  userId: string,
  query: string,
  options: { limit?: number } = {},
): Promise<RetrievalResult> {
  const embedder = getEmbedder();
  const limit = options.limit ?? MAX_SOURCES;

  const rows = await all<CandidateRow>(
    `SELECT c.id, c.document_id, c.chunk_index, c.page_start, c.page_end, c.section,
            c.content, c.embedding, c.embedding_model, d.title, d.filename, d.version
     FROM chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = ?
       AND d.user_id = ?
       AND d.is_current = 1
       AND d.status = 'ready'`,
    [userId, userId],
  );

  if (rows.length === 0) {
    const anyReady = await one<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM documents
       WHERE user_id = ? AND is_current = 1 AND status = 'ready'`,
      [userId],
    );

    return {
      sources: [],
      reason: (anyReady?.count ?? 0) > 0 ? "embedding_mismatch" : "no_documents",
    };
  }

  // Chunks can outlive an embedding-provider switch. Those rows still carry
  // text, so they stay searchable through BM25; only matching models feed the
  // vector score.
  const hasVectors = rows.some((row) => row.embedding_model === embedder.id);
  const queryVector = hasVectors ? (await embedder.embed([query]))[0] : undefined;
  const isHash = embedder.id.startsWith("hash:");
  const weights = queryVector ? (isHash ? HASH_WEIGHTS : DENSE_WEIGHTS) : { vector: 0, lexical: 1 };

  const vectors = new Map<string, Float32Array>();
  if (queryVector) {
    for (const row of rows) {
      if (row.embedding_model !== embedder.id) continue;
      const vector = deserializeVector(row.embedding);
      if (vector.length === queryVector.length) vectors.set(row.id, vector);
    }
  }

  const lexicalScores = bm25(query, rows.map((row) => row.content));
  const maxLexical = Math.max(0.0001, ...lexicalScores);

  const candidates = rows.map((row, index) => {
    const vector = vectors.get(row.id);
    const vectorScore = vector && queryVector ? Math.max(0, dot(queryVector, vector)) : 0;
    const lexicalScore = (lexicalScores[index] ?? 0) / maxLexical;
    return {
      row,
      vector: vector ?? new Float32Array(0),
      vectorScore,
      lexicalScore,
      score: weights.vector * vectorScore + weights.lexical * lexicalScore,
    };
  });

  const ordered = candidates.sort(
    (a, b) => b.score - a.score || a.row.chunk_index - b.row.chunk_index,
  );

  let ranked = ordered.filter((candidate) => candidate.score >= MIN_SCORE).slice(0, TOP_CANDIDATES);
  let weak = false;
  if (ranked.length === 0) {
    // No term and no vector cleared the floor. Return the start of each
    // document so the reader can see what is in there, rather than refusing.
    weak = ordered.length > 0;
    const seen = new Set<string>();
    ranked = ordered
      .filter((candidate) => {
        if (seen.has(candidate.row.document_id)) return false;
        seen.add(candidate.row.document_id);
        return true;
      })
      .slice(0, 3);
  }

  if (ranked.length === 0) return { sources: [], reason: "no_match" };

  // Maximal Marginal Relevance: relevance minus similarity to already-picked.
  const selected: typeof ranked = [];
  const pool = [...ranked];
  while (selected.length < limit && pool.length > 0) {
    let bestIndex = 0;
    let bestValue = -Infinity;

    for (let index = 0; index < pool.length; index += 1) {
      const candidate = pool[index]!;
      const redundancy =
        selected.length && candidate.vector.length > 0
          ? Math.max(
              ...selected
                .filter((picked) => picked.vector.length > 0)
                .map((picked) => dot(candidate.vector, picked.vector)),
              0,
            )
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
    weak,
  });

  return { sources, weak: weak || undefined };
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
  const terms = expandQuery(query);
  if (terms.length === 0 || documents.length === 0) return documents.map(() => 0);

  const tokenized = documents.map((document) => tokenize(document));
  const lengths = tokenized.map((tokens) => tokens.length);
  const averageLength = lengths.reduce((sum, length) => sum + length, 0) / documents.length || 1;
  const documentFrequency = new Map<string, number>();

  for (const term of terms) {
    let count = 0;
    for (const tokens of tokenized) {
      if (tokens.some((token) => tokenMatches(token, term))) count += 1;
    }
    documentFrequency.set(term, count);
  }

  const k1 = 1.2;
  const b = 0.75;
  const total = documents.length;

  return tokenized.map((tokens, index) => {
    let score = 0;
    for (const term of terms) {
      const tf = tokens.reduce(
        (count, token) => (tokenMatches(token, term) ? count + 1 : count),
        0,
      );
      if (tf === 0) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const length = lengths[index] ?? averageLength;
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * length) / averageLength)));
    }
    return score;
  });
}
