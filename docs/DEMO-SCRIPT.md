# Demo script

A ~4–5 minute walkthrough for the submission video. Record it against the live
deployment (<https://ragapp-sdmd.vercel.app>) or a local `npm run dev`; the
steps are identical. Sign up with a fresh account so the recording shows the
empty state.

## Preconditions

1. Generate the sample PDFs if they are missing: `npm run sample:pdfs`.
2. Make a copy of the v2 agreement **with the v1 filename**, because
   auto-versioning matches on filename:
   `Copy-Item "samples/acme-service-agreement v2.pdf" "$env:TEMP\acme-service-agreement.pdf"`.
3. Open the app, click **Create account**, and sign up (password ≥ 10 chars).

## Script

1. **0:00–0:25 — Landing.** Show the marketing page and say what the app is:
   Next.js UI + Express API in one deployment, strict TypeScript, Postgres.
2. **0:25–0:50 — Sign up and empty workspace.** Create the account, land in
   `/workspace`, point at the empty conversation, documents list and chat
   empty state.
3. **0:50–1:35 — Upload v1.** Click **Upload document** and upload
   `samples/acme-service-agreement.pdf`. The upload request returns only when
   ingest is finished, so the row appears as **v1 · ready** (1 page, 1 chunk).
   Mention: PDF → layout-aware lines/tables → sentence chunks → hashed
   embeddings, all inside the request.
4. **1:35–2:20 — Ask a grounded question.** Ask:
   *"What is the termination notice period in the Acme agreement?"*
   - The answer quotes Clause 2 (30 days) and carries a `[1]` citation.
   - Click the citation chip: the source modal opens the excerpt, page and
     the embedded PDF.
   - Say: no LLM key is configured, so the answer is extractive — it quotes
     validated source lines instead of generating prose.
5. **2:20–3:05 — Versioning.** Upload the renamed copy from
   `%TEMP%\acme-service-agreement.pdf`. v1 becomes **"(old)"**, v2 is
   current. Ask: *"Does the new version change the termination clause?"*
   - The answer cites only v2 and quotes Clause 2 (60 days); the old 30-day
     clause is not retrieved because only the current version is searchable.
6. **3:05–3:45 — Tables.** Upload `samples/employee-handbook-2026.pdf` and ask
   *"Which benefits are in the table and who is eligible?"* Show that the
   quoted row keeps its columns (`Health insurance | Full-time employees |
   Monthly`).
7. **3:45–4:20 — Refusal.** In the same conversation ask an off-topic
   question: *"Who won the 1998 FIFA World Cup final?"* The answer says it
   could not find anything in the documents — no invented answer, no bogus
   citation.
8. **4:20–5:00 — Delete.** Delete the agreement (all versions) and the
   handbook, then ask the termination question again: with no documents left
   the app answers "I couldn't find anything in your documents…". Sign out.

## The one decision to defend hardest

We chose **grounded citations over fluent generation**: no answer may
mention a source that was not retrieved, citations are validated against the
retrieved excerpt set, and an off-topic follow-up is refused even though the
retrieval step still sees the previous turn. Rationale: users "make real
decisions based on these answers. A wrong answer was worse than no answer,
and I need to see where each answer came from."

## Notes for the recorder

- Record the browser only; system audio is not needed (add captions/voiceover).
- Keep the total under 6 minutes; pause between steps and cut dead time.
- Show the URL in the address bar so the live deployment is visible.
- Optional talking point: with `LLM_API_KEY` set, the same retrieval feeds an
  OpenAI-compatible model and the SSE stream emits tokens; without a key the
  app falls back to the extractive mode shown here.
