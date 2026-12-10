# Demo script

A ~4 minute walkthrough for the video. Record it against a fresh clone
with `npm run dev`, sign up, upload the sample documents, and ask
questions. The sample PDFs are generated with `npm run sample:pdfs`.

## Preconditions

1. Open <http://localhost:3000>.
2. Click **Create account** and sign up (or sign in if you already have an
   account).
3. Generate sample documents: `npm run sample:pdfs` (creates
   `samples/acme-service-agreement.pdf` (v1), `samples/acme-service-agreement v2.pdf`,
   `samples/employee-handbook-2026.pdf`).
4. In the workspace, click **Upload document** and upload the two Acme
   agreement files (the second one will become **v2** automatically because
   the filename matches) and the handbook.

## Script

1. **0:00–0:30 — Landing.** Show the marketing page: "Chat with your
   documents. Get answers you can check."
2. **0:30–1:00 — Sign up.** Create an account with email + password (min 10
   chars). Show the login screen error path briefly (optional).
3. **1:00–1:30 — Workspace, empty state.** Show the sidebar (conversations,
   documents), the chat area with the empty state copy.
4. **1:30–2:30 — Upload v1.** Upload the first Acme agreement PDF. Show the
   document appearing with status "Processing…" and then "ready", v1,
   4 pages, 12 chunks.
5. **2:30–3:00 — Upload v2.** Upload the same file under a new name. Show
   v1 marked "(old)", v2 current.
6. **3:00–3:45 — Ask a question that exists in the current version.** Ask:
   "What is the termination clause in the Acme agreement?"
   - Answer streams in extractive mode (no LLM key) or LLM mode (with a key).
   - The answer cites [1]/[2]; clicking a citation opens the source modal
     with the excerpt and the embedded PDF.
7. **3:45–4:15 — Version question.** Ask: "Does the new version change the
   termination clause?"
   - Answer must reflect that only v2 is current (the old clause must not
     be cited).
8. **4:15–4:30 — Table question.** Upload the employee handbook and ask:
   "What are the benefits table columns?" (or any question answered by the
   table rows). Show that table rows were kept intact.
9. **4:30–5:00 — Delete.** Delete the handbook (all versions) and show it
   is really gone: ask the question again — "I couldn't find anything in
   your documents".

## The one decision to defend hardest

We chose **grounded citations over fluent generation**: no answer may
mention a source that was not retrieved, and citations are validated
against the retrieved excerpt set. Rationale: users "make real decisions
based on these answers. A wrong answer was worse than no answer, and I need
to see where each answer came from."

## Notes for the recorder

- Use the system audio / no network changes.
- Pause between steps as needed; the total target is under 6 minutes.
- Mention where you configured the LLM (optional): without
  `LLM_API_KEY` the demo shows extractive mode.
