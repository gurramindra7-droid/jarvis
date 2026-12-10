# Troubleshooting RAG 2.O

For operators of a deployed RAG 2.O (Render + Vercel + MongoDB Atlas, see `deploy/RENDER_VERCEL.md`).
Start with the three checks below; most problems show up in one of them.

1. **Health:** open `https://<api>/api/health`. Expect `mongo: true`, `vectors.index: "ready"`, `storage: "gridfs"`.
2. **Settings → Integrations** (any signed-in user): vector index (`Ready` / `Building` / `Missing`), original-file storage, AI provider key.
3. **Render logs:** every error a user sees ends with `(Ref 3fa9c2d1)`. Search the logs for `[3fa9c2d1]` to find the server side of it.
   Startup problems are logged as `[config] FATAL` / `[startup] FATAL` with the exact fix.

After every deploy, run the smoke test from `server/` with a dedicated test account:

```bash
SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke -- https://your-app.vercel.app
```

## Symptom → cause → fix

| Symptom (what users see) | Likely cause | How to confirm | Fix |
|---|---|---|---|
| "Not enough evidence" for a file that is clearly about the question, right after upload | (c) Vector index not ready, or the document was marked indexed before Atlas could search it | Health `vectors.index` is `building`/`missing`; question log shows **no retrieved passages** (best match empty) | Wait for `ready`. New documents now only show **Indexed** once Atlas returns them; documents indexed before this fix: **Reprocess**. If `missing`, create the index (deploy guide, section 2). |
| "Not enough evidence" for files uploaded on another machine; some files work only locally, others only in production | (g) Two servers share one database but use different vector stores (e.g. laptop `VECTOR_STORE=chroma` + production `atlas`). Each marks files "indexed" whose vectors live only in its own store, and each picks up the other's queued uploads. | Retrieval Insights → question log: a file's questions only ever retrieve passages on one side. In Atlas, `vector_chunks` has no rows for a document whose `chunkCount` > 0 | Give every environment its own database. The server now refuses to start when the database was indexed with a different vector setup (`[startup] FATAL: This database ... is indexed with vector setup ...`). Reprocess affected documents on the side that should own them. |
| File stuck in **Processing**, or **Failed: "The original file is no longer in storage"** | (b) Originals were on Render's disk, which is wiped on restart/redeploy | Health `storage` is `local`; the failure code is `file_missing` | Set `STORAGE_BACKEND=gridfs`, redeploy, upload the file again. Files uploaded after the switch survive restarts. |
| **Failed: "Processing stopped before it finished, more than once"** | (b) The ingest was killed twice (out of memory, or the server restarted mid-ingest) | Render logs show an out-of-memory restart around the upload time; failure code `interrupted` | Retry once. If it repeats: lower `EMBED_BATCH` (default 16), keep `INGEST_CONCURRENCY=1`, split the file, or lower `MAX_FILE_MB`. Measure with `node --expose-gc --max-old-space-size=400 scripts/measure-ingest-memory.mjs pdf`. |
| **Failed: "No text found. This PDF looks scanned"** | (a) The PDF has no text layer (pages are images) | Open the PDF and try to select text; failure code `no_text` | Upload a text PDF (export from the source app, or run OCR first). OCR is not built in yet (see below). |
| **Failed: "Saved, but the search index has not picked this document up yet"** | (c) Atlas did not return the new vectors within `SEARCHABLE_TIMEOUT_MS` (60 s) | Health `vectors.index` not `ready`, or Atlas is slow | Retry in a minute. Check the index in Atlas → Search & Vector Search. |
| Answer fails: "The AI provider is busy right now (rate limit reached)" | (e) Groq 429 | Logs: `[chat] [ref] answer failed (provider_busy)` | Wait a minute; for sustained traffic use a paid Groq tier or a smaller model. |
| Answer fails: "The AI provider rejected the server's API key" | (e) Wrong/revoked `GROQ_API_KEY` | Logs: `provider_auth`; Settings → Integrations shows the key status | Set a valid key in Render → Environment. |
| "Waking up the server…" for up to a minute, then everything works | (f) Render free tier sleeps after 15 min idle | Normal | Expected on the free tier. A paid instance (or an uptime pinger hitting `/api/health`) avoids it. |
| "The server is not responding. It may be restarting." | (f) The API is down or crash-looping | Render → Events/Logs; look for `FATAL` lines | Fix the reported configuration problem and redeploy. |
| Answer stops halfway: "The answer was interrupted (the connection closed early)" | (f) The stream was cut by a proxy or restart | Logs around the time; Render restarts | Ask again. If frequent, check for out-of-memory restarts. |
| Answers are vague, or "Not in docs" although passages were retrieved | (d) Retrieved passages are weakly related; or the question asks about a whole file | Question log: best match just above the threshold; outcome **Not in docs** | Name the file in the question ("Summarise 2027_Syllabus.pdf"); the assistant then reads that document directly. See calibration below. |

The letters refer to the failure classes used in the production incident report: (a) no extractable text,
(b) ingestion died, (c) not yet searchable, (d) below threshold, (e) LLM provider, (f) transport, (g) a bug
or misconfiguration in the vector store setup.

## Reading the Retrieval Insights diagnostics

Administrators: **Retrieval Insights** (left navigation).

- **How well do questions match the documents?** Histogram of each question's best similarity. Bars left of the
  *minimum evidence* line never reached the AI. A pile just left of the line means the threshold may be too strict;
  a pile near 0 means people ask about things that are not in the documents (or the documents are not searchable;
  check health first).
- **Question log**, click a row:
  - **Outcome**: *Answered*, *No match* (nothing passed the threshold, AI not called), *Not in docs* (the AI read the
    passages and found no answer), *Failed* (provider or server error; the `requestId` is in the audit log entry).
  - **Best match**: the top similarity. Empty means the search returned nothing at all, which almost always means
    the vectors are missing or not searchable (classes c and g), not that the question was bad.
  - **Cited sources / retrieved passages**: which file and chunk each passage came from and whether it passed.
    Passages retrieved because the question named the file are marked as document mode.
- **Processing failures** card: documents that failed to index, with the reason. **Reprocess** retries them.

## Similarity threshold calibration

`MIN_SIMILARITY` is a cosine similarity between the question and a passage (all-MiniLM-L6-v2 embeddings).
Both vector stores report the same number for the same vectors: Chroma returns `1 - cosine distance`, Atlas returns
`(1 + cosine) / 2`, which the server converts back (verified: a chunk queried with its own vector scores 1.000 in
Atlas, and the same conversion is covered by the test suite running against both backends).

Production data from 9–10 Nov 2026 (13 questions): answered questions had a best match of 0.34–0.46, *Not in docs*
0.25–0.35, *No match* 0.12–0.17. **0.25** separates them, so it stays the default for both backends. Revisit it
with the Insights histogram once there are a few hundred questions; lowering it sends weaker passages to the AI
(more *Not in docs*), raising it answers fewer questions.

## Running production's stack locally

```bash
docker compose --profile atlas up -d atlas-local        # MongoDB with $vectorSearch, port 27019
# server/.env (local only):
#   MONGO_URI=mongodb://127.0.0.1:27019/company_rag?directConnection=true
#   VECTOR_STORE=atlas
#   STORAGE_BACKEND=gridfs
cd server && npm run dev
npm run test:all                                        # the test suite against Chroma and against Atlas
```

Never point a local server at the production database. The server refuses to start if the database
was indexed with a different vector store; it cannot detect two servers with the *same* setup sharing
a database, and those would still both process the ingest queue.

## Scanned PDFs (OCR): options, not implemented

| Option | Fits 512 MB? | Quality | Cost | Notes |
|---|---|---|---|---|
| `tesseract.js` (WASM) in the API process | Barely: ~150–250 MB extra per page being processed, slow (5–20 s/page on 0.1 CPU) | Good for clean scans, weak for tables/handwriting | Free | Would need a page limit and a separate low-priority queue; risks out-of-memory restarts on the free tier. |
| Separate OCR worker (Docker with `ocrmypdf` + Tesseract) | Yes (runs elsewhere) | Very good, adds a text layer to the PDF | Another service (Render paid or a small VM) | Cleanest architecture: the API sends scanned PDFs to the worker and indexes the returned text PDF. |
| Cloud OCR API (Google Document AI, AWS Textract, Azure Document Intelligence) | Yes | Best, including tables and forms | Pay per page (roughly $1.50 per 1,000 pages) | Documents leave your infrastructure: needs a data-processing decision and an API key. |
| Ask users to upload text PDFs | Yes | n/a | Free | Current behaviour: scanned PDFs fail with a clear reason. |

Recommendation: keep the clear failure on the free tier; if scanned documents are common, add the separate
`ocrmypdf` worker. Not implemented without approval.
