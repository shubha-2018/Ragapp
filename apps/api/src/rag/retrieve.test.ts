import assert from "node:assert/strict";
import { test } from "node:test";
import { bm25, expandQuery, stem, tokenize } from "./retrieve.js";
import { bestLines, extractiveAnswer } from "./generate.js";
import type { RetrievedSource } from "./retrieve.js";

test("stem folds plurals and past tense", () => {
  assert.equal(stem("documents"), "document");
  assert.equal(stem("skills"), "skill");
  assert.equal(stem("studied"), "study");
  assert.equal(stem("studies"), "study");
  assert.equal(stem("analysis"), "analysis");
});

test("tokenize drops stopwords and stems the rest", () => {
  assert.deepEqual(tokenize("What are the requirements?"), ["requirement"]);
});

test("expandQuery includes synonym families", () => {
  const expanded = expandQuery("where did he study?");
  assert.ok(expanded.includes("study"));
  assert.ok(expanded.includes("education"));
  assert.ok(expanded.includes("university"));

  const skills = expandQuery("what is the tech stack?");
  assert.ok(skills.includes("skill"));
  assert.ok(skills.includes("language"));

  const termination = expandQuery("What is the termination notice period?");
  assert.ok(termination.includes("termination"));
  assert.ok(termination.includes("terminate"));
});

test("bm25 ranks the chunk that actually holds the answer", () => {
  const documents = [
    "Employee Handbook 2026. Health insurance is available to full-time employees.",
    "Education: Bachelor of Engineering in Computer Science, Pune University, 2022.",
    "Skills: TypeScript, React, Node.js, PostgreSQL.",
  ];

  const study = bm25("Where did he study?", documents);
  assert.equal(study.indexOf(Math.max(...study)), 1);

  const skills = bm25("Which programming languages does he know?", documents);
  assert.equal(skills.indexOf(Math.max(...skills)), 2);

  const irrelevant = bm25("What is the capital of France?", documents);
  assert.ok(irrelevant.every((score) => score === 0));
});

test("bm25 matches table rows for deadline questions", () => {
  const documents = [
    "ViralLens Take-Home: Chat With Your Documents. Build an app where anyone can upload documents.",
    "Item | Details\nDeadline | 48 hours from receiving this brief\nAI tools | Expected.",
  ];
  const scores = bm25("What is the deadline?", documents);
  assert.equal(scores.indexOf(Math.max(...scores)), 1);
});

test("bestLines quotes the line that answers the question", () => {
  const content =
    "Item | Details\nDeadline | 48 hours from receiving this brief\nAI tools | Expected.";
  const answer = bestLines(content, "What is the deadline?");
  assert.match(answer, /48 hours/);
});

test("bestLines prefers the clause over the document title", () => {
  const content = [
    "Acme Service Agreement",
    "Agreement between Acme Corp and Beta LLC.",
    "Clause 1: The services are provided by Acme Corp.",
    "Clause 2: Either party may terminate with 30 days written notice.",
    "Clause 3: Payment is due within 14 days of invoice.",
  ].join("\n");
  const answer = bestLines(content, "What is the termination notice period in the Acme agreement?");
  assert.match(answer, /30 days written notice/);
  assert.doesNotMatch(answer, /Agreement between Acme Corp and Beta LLC/);
});

function source(id: string, content: string): RetrievedSource {
  return {
    id,
    documentId: `doc-${id}`,
    title: `Doc ${id}`,
    filename: `${id}.txt`,
    version: 1,
    pageStart: 1,
    pageEnd: 1,
    section: null,
    content,
    excerpt: content,
    score: 1,
    vectorScore: 1,
    lexicalScore: 1,
  };
}

test("extractiveAnswer refuses an off-topic follow-up", () => {
  const answer = extractiveAnswer([source("1", "Termination requires 30 days notice.")], {
    question: "Who won the 1998 FIFA World Cup final?",
    weak: true,
  });
  assert.match(answer, /couldn't find anything in your documents/);
});

test("extractiveAnswer keeps citation numbers aligned after filtering", () => {
  const answer = extractiveAnswer(
    [source("1", "Payment is due within 14 days of invoice."), source("2", "Termination requires 30 days notice.")],
    { question: "What is the termination notice?" },
  );
  assert.match(answer, /\*\*2\. Doc 2/);
  assert.match(answer, /Citations: \[2\]/);
  assert.doesNotMatch(answer, /Payment is due/);
});

test("bestLines keeps wrapped table cells readable", () => {
  const content =
    "Item | Details\nDeadline | 48 hours from receiving this brief\n" +
    "TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express\n" +
    "Stack backend. Everything else is your choice\n" +
    "AI tools | Expected. Use Claude Code, Cursor or anything else";
  const answer = bestLines(content, "What is the tech stack?");
  assert.match(answer, /TypeScript/);
  assert.match(answer, /Express/);
  assert.match(answer, /Stack backend/);
});
