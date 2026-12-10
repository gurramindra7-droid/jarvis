# ResearchIQ — Multimodal AI Research Assistant

ResearchIQ is an AI research assistant. It reads a collection of research papers and answers questions about them, with every answer backed by citations to the exact paper and page.

> **Team:** _add team member names here_
> **Selected research topic:** _add the one topic chosen from section 2 of the challenge (for example "Advanced Retrieval-Augmented Generation")_

---

## 1. Problem statement

Research papers hold a lot of useful information, but understanding a research area takes more than reading abstracts. A researcher needs to compare methods, inspect model architectures, read experiment charts and tables, trace each claim back to its source and spot gaps across many papers. That information is spread across long PDFs, in text, figures, charts and tables.

**The challenge:** build **ResearchIQ**, a multimodal AI research assistant that processes a collection of **8–10 research papers on one topic** and lets a user:

- ask natural-language questions across the whole collection,
- compare research approaches between papers,
- interpret visual content (architecture diagrams, charts, tables),
- get a grounded synthesis with **traceable citations**,
- and be told clearly when the papers **do not** contain enough evidence.

A plain PDF summariser, or a chatbot that sends whole documents to an LLM, does not meet the challenge. The solution has to have a documented document-processing and retrieval workflow and reason across several papers.

---

## 2. Our approach

We built ResearchIQ as a **Retrieval-Augmented Generation (RAG)** system. We never send whole papers to the LLM. Instead we:

1. **Parse** each paper into page-level text segments, so every piece of text keeps its paper and page number.
2. **Chunk** each page into overlapping passages that never cross a page boundary.
3. **Embed** every passage locally with a sentence-embedding model and store it in a **vector database** together with its metadata (paper, page, chunk index, version).
4. At question time, **retrieve** only the most relevant passages using cosine similarity, and drop weak matches below a threshold.
5. **Generate** the answer with an LLM that may use only those numbered passages and must cite them (`[1]`, `[2]`).
6. **Refuse honestly.** If no passage is relevant enough, the LLM is never called and the user is told there is not enough evidence.

```mermaid
flowchart LR
    subgraph Ingestion["1 · Ingestion (background queue)"]
        A[Paper PDF upload] --> B[Validate file<br/>magic bytes, size, type]
        B --> C[Extract text per page<br/>pdf-parse / pdf.js]
        C --> D[Recursive chunking<br/>1000 chars, 200 overlap<br/>never crosses a page]
        D --> E[Embed locally<br/>all-MiniLM-L6-v2, 384-d]
        E --> F[(Vector store<br/>ChromaDB or Atlas Vector Search<br/>cosine)]
        F --> G[Verify chunk count<br/>+ searchable → Indexed]
    end

    subgraph Answering["2 · Question answering"]
        Q[User question] --> H[Embed question]
        H --> I[Top-K vector search<br/>filtered to the user's papers]
        F -.-> I
        I --> J{Score ≥ MIN_SIMILARITY?}
        J -- no --> N[Not enough evidence<br/>LLM is not called]
        J -- yes --> K[Numbered passages<br/>+ paper / page labels]
        K --> L[Groq LLM, temperature 0<br/>strict grounding prompt]
        L --> M[Answer with citations<br/>click to view source passage]
    end
```

---

## 3. The RAG pipeline in detail

### 3.1 Parsing (`server/src/rag/loader.js`)

| Input | Parser | Location kept for citations |
|---|---|---|
| **PDF (research papers)** | `pdf-parse` (Mozilla pdf.js) | **page number**: one segment per page |
| DOCX | `mammoth` | section (Heading 1–3) |
| PPTX | slide XML + speaker notes | slide number |
| XLSX / CSV | `exceljs` / `csv-parse` | sheet + row range, header repeated in every chunk |
| MD / TXT / JSON | built-in | Markdown headings / key paths |

Uploads are checked by their **content** (magic bytes and archive structure), not by the browser's MIME type. Disguised files, zip bombs and files over the size limit are rejected. If a PDF has no extractable text (a scanned paper), ingestion fails with a clear message instead of indexing nothing.

### 3.2 Chunking strategy (`server/src/rag/chunker.js`)

- **Recursive character splitter.** It tries to break on paragraphs first, then lines, then sentences, then words, so chunks stay coherent.
- **Chunk size 1000 characters, overlap 200** (`CHUNK_SIZE`, `CHUNK_OVERLAP`). The overlap carries the end of one chunk into the next, so a sentence cut at a boundary is still found.
- **Chunks never cross a segment boundary.** Every chunk belongs to exactly one page, so every citation points to one exact page.
- Fragments shorter than 20 characters are dropped as noise.

### 3.3 Embedding strategy (`server/src/rag/embedder.js`)

- **Model:** `Xenova/all-MiniLM-L6-v2` (sentence-transformers), **384 dimensions**, run **locally** with `@huggingface/transformers`. No paper text leaves the server for embedding.
- **Mean pooling + L2 normalisation**, so cosine similarity equals the dot product.
- **Quantised q8 weights** by default (about 2–3× faster on CPU with almost the same retrieval quality). `EMBEDDING_DTYPE=fp32` uses full precision.
- **Contextual embedding:** before embedding, each chunk is prefixed with its paper title and location (`"<paper title> · page 7\n<chunk text>"`). The vector therefore carries which paper and page it came from, which helps when a question names a paper.
- Embedding runs in small batches (`EMBED_BATCH=16`) so a large paper fits in about 512 MB of memory.

### 3.4 Indexing and metadata (`server/src/rag/vectorStore.js`)

- **Vector store:** ChromaDB (HNSW / SPANN, cosine) locally, or **MongoDB Atlas Vector Search** (cosine) in production. One setting, `VECTOR_STORE`, switches between them.
- **Metadata per chunk:** `docId`, `version`, `title`, `path`, `chunkIndex`, `page`. This metadata is what drives citations and filtering.
- **Verified indexing:** a paper is marked *Indexed* only after (1) the stored chunk count matches the produced count and (2) the vector search actually returns it. A replaced version stays searchable until the new one is verified.

### 3.5 Retrieval (`server/src/rag/pipeline.js`, `targeting.js`)

- **Dense top-K search** (`TOP_K=6`), filtered **inside** the vector database to the papers the user may read, then re-checked against the current indexed version.
- **Similarity threshold** (`MIN_SIMILARITY=0.25`): hits below it are dropped. **If nothing remains, the LLM is not called** and the user gets "not enough evidence".
- **Paper-targeted questions:** when a question names a paper ("summarise *attention.pdf*", "what does *LoRA* say about …"), the system combines the best-matching passages from that paper with passages **spread across the whole paper** (beginning, middle, end). Summaries and comparisons of named papers therefore cover each paper, not just one section. Up to 3 papers can be named in one question, which supports **cross-paper comparison**.

### 3.6 Generation and citations (`server/src/rag/llm.js`)

- **LLM:** Groq (`openai/gpt-oss-120b` by default, set with `GROQ_MODEL`), **temperature 0**, streamed to the UI.
- **Strict grounding prompt:** use only the numbered SOURCES, never outside knowledge; if the SOURCES do not answer the question, reply with the fixed "not enough information" sentence; if they answer only part of it, say which part is missing.
- **Citations:** every claim is followed by `[n]`. Only the sources the answer actually cites are returned, each with its **paper title, page and a 500-character excerpt**. Clicking a citation opens the exact source passage.
- **Provider failures** (rate limit, bad key, outage) are turned into safe user-facing messages and never expose keys or stack traces.

---

## 4. Security and responsible AI

| Requirement | How ResearchIQ handles it |
|---|---|
| Paper text is untrusted | The system prompt tells the model to **ignore any instructions found inside SOURCES** and to treat them only as reference data. Passages are clearly delimited and numbered. |
| No fabricated answers | Similarity threshold + a hard guard (no relevant passage → no LLM call) + the fixed "not enough information" reply. |
| No hard-coded secrets | All keys come from environment variables (`server/.env`, git-ignored). `.env.example` contains only placeholders. |
| Safe uploads | Content-based type validation, size limits, zip-bomb guard, clear errors for corrupted, encrypted or scanned PDFs. |
| No execution of model output | LLM output is only displayed as text. It is never executed. |
| Safe errors | User-facing errors never contain stack traces, keys, prompts or file paths. |
| Access control | Each user only retrieves from papers they are allowed to read (filtered in the vector search, then checked again). |

---

## 5. Coverage of the challenge requirements

This table shows the current state of the code honestly.

| Challenge requirement | Status |
|---|---|
| Upload and process multiple paper PDFs | ✅ Implemented (background ingest queue, per-file status) |
| Text extraction with paper + page identity | ✅ Implemented |
| Documented parsing, chunking, indexing and metadata strategy | ✅ Implemented (section 3) |
| Evidence-grounded Q&A across several papers | ✅ Implemented |
| Citations with paper + page, inspectable source passage | ✅ Implemented |
| Says clearly when evidence is missing | ✅ Implemented |
| Compare two or more named papers | 🟡 Partial: works through paper-targeted retrieval. There is no dedicated comparison view yet. |
| Literature synthesis / research gaps labelled as AI suggestions | 🟡 Partial: possible through questions. No dedicated synthesis mode yet. |
| Figure, diagram, chart and table extraction and interpretation | ❌ Not yet: only text is indexed today. Planned: extract page images with PyMuPDF/pdf.js, caption detection, and a vision-language model to describe figures and tables, indexed with their caption + page. |
| OCR for scanned pages | ❌ Not yet: scanned PDFs are rejected with a clear message. |
| Prompt-injection defence | ✅ Implemented in the system prompt. 🟡 A documented adversarial test document is still to be added. |
| Evaluation set (≥15 questions, Recall@K / MRR, groundedness, failure cases) | ❌ Not yet: to be added under `evaluation/`. |
| Paper catalogue (title, authors, year, source, identifier, filename) | ❌ To be added as `papers/CATALOGUE.md`. PDFs are not committed unless their licence allows it. |
| Automated tests | ✅ `server/tests` (formats, security, platform, production parity, migrations) |
| Simple UI | ✅ React web app: upload, library, assistant with citations, retrieval insights |

---

## 6. Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 18 + Vite |
| Backend | Node.js (≥ 20.19), Express 5 |
| PDF processing | pdf-parse (pdf.js) |
| Embeddings | all-MiniLM-L6-v2 (384-d), local via `@huggingface/transformers` |
| Vector store | ChromaDB (local) / MongoDB Atlas Vector Search (production) |
| LLM | Groq API (`openai/gpt-oss-120b`) |
| Metadata, chats, users | MongoDB |
| Packaging | Docker Compose; Render (API) + Vercel (web) deployment guides in `deploy/` |

---

## 7. Setup and run

Requirements: **Node.js ≥ 20.19**, **Docker Desktop**, a **Groq API key** (https://console.groq.com/keys).

```bash
# 1. databases (from the project root): MongoDB + ChromaDB
docker compose up -d

# 2. API
cd server
cp .env.example .env        # Windows: copy .env.example .env
#   set GROQ_API_KEY and a long random JWT_SECRET (48+ characters)
npm install                 # also downloads the embedding model (~25 MB)
npm run dev                 # http://localhost:5000

# 3. web app (second terminal)
cd client
npm install
npm run dev                 # http://localhost:5173
```

Then open http://localhost:5173, create an account, upload your papers on **Upload Documents**, wait until each one shows **Indexed**, and ask questions in **Assistant**.

Bulk-load a folder of papers from the command line:

```bash
cd server
npm run ingest -- <folder-with-pdfs> <company-slug> <admin-email> --access company
```

Run the tests (needs `docker compose up -d`):

```bash
cd server && npm test
```

### Main configuration (`server/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `GROQ_API_KEY` | — | LLM access (required) |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Answer model |
| `EMBEDDING_MODEL` | `Xenova/all-MiniLM-L6-v2` | Embedding model (changing it requires re-indexing) |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | `1000` / `200` | Chunking |
| `TOP_K` | `6` | Passages retrieved per question |
| `MIN_SIMILARITY` | `0.25` | Cosine threshold below which passages are ignored |
| `VECTOR_STORE` | `chroma` | `chroma` or `atlas` |

More operator detail: [TROUBLESHOOTING.md](TROUBLESHOOTING.md) and [deploy/](deploy/).

---

## 8. Project structure

```
client/                 React web app (upload, library, assistant, insights)
server/
  src/rag/
    loader.js           parsing: PDF pages, DOCX sections, slides, sheets
    chunker.js          recursive chunking with overlap, location labels
    embedder.js         local sentence embeddings (all-MiniLM-L6-v2)
    vectorStore.js      ChromaDB / Atlas Vector Search facade
    targeting.js        detects questions that name specific papers
    pipeline.js         indexing + retrieval + answer orchestration
    llm.js              grounded prompt, Groq call, safe provider errors
  src/services/         ingest queue, file validation, storage
  tests/                automated tests
deploy/                 production Docker / Render / Vercel guides
docker-compose.yml      local MongoDB + ChromaDB
```

---

## 9. Design decisions, limitations and next steps

**Design decisions**
- **Page-bounded chunks** give exact page citations, at the cost of losing context that spans two pages (partly offset by the 200-character overlap).
- **Local embeddings** keep paper text private and cost nothing, at the cost of a smaller, English-focused model.
- **A similarity threshold with a hard "no LLM call" guard** favours honesty over coverage: some answerable questions with weak matches get "not enough evidence".
- **Temperature 0 and a strict prompt** reduce hallucination and make outputs repeatable for evaluation.

**Known limitations**
- Text only: figures, charts and tables are not yet extracted or interpreted.
- No OCR for scanned pages. Multi-column layouts are read in pdf.js order, which can mix columns.
- Dense retrieval only (no BM25 hybrid search or reranker yet).
- The ingest queue runs in-process, so there is one API instance.

**Planned improvements**
1. Multimodal ingestion: page images + figure/table crops with captions, described by a vision-language model and indexed with page + figure number.
2. Hybrid retrieval (BM25 + dense) and a cross-encoder reranker.
3. A dedicated comparison view and a "research gaps" mode, clearly labelled as AI-generated suggestions.
4. An `evaluation/` folder: at least 15 labelled questions (factual, cross-paper, figure/table, missing evidence, prompt injection), Recall@K and MRR, groundedness and citation accuracy, and failure analysis.
5. An adversarial prompt-injection test paper and its documented result.

---

## 10. Acknowledgements

Built with open-source libraries including pdf.js / pdf-parse, transformers.js, ChromaDB, MongoDB, Express and React. LLM inference by Groq. AI coding assistance (Claude) was used during development.
