# RAG 2.O — Enterprise Knowledge Intelligence

**Architected & Engineered by Gurram Indrasena Yadav**

A multi-company, permission-aware Retrieval-Augmented Generation platform. Companies upload their documents; employees ask questions and get answers grounded **only** in documents they are authorized to read, with citations to the exact page, sheet, slide or section.

```
React 18 + Vite (RAG 2.O UI, Three.js intro)
        │  HTTP-only session cookie + CSRF header
        ▼
Express 5 API ─────────────► MongoDB      users · memberships · groups · invites · documents · conversations · audit log
   │  authz service              ▲
   │  (tenant + role + doc ACL)  │ trusted retrieval scope (per question)
   ▼                             │
RAG pipeline ── ingest queue ──► private file storage (server/storage, random names)
   │   extract → chunk → embed (local all-MiniLM) → ChromaDB (one collection per company, docId+version metadata)
   └─► answer: scope → embed question → Chroma search filtered to scope → re-check → threshold → Groq LLM → citations
```

## Quick start (Windows / macOS / Linux)

Requirements: Node.js ≥ 20.19, Docker Desktop, a Groq API key.

```bash
# 1. databases (from the project root)
docker compose up -d
docker ps                      # mongo (healthy) + chroma

# 2. API
cd server
cp .env.example .env           # Windows: copy .env.example .env
#   set GROQ_API_KEY and a long random JWT_SECRET (48+ characters)
npm install
npm run dev                    # http://localhost:5000  (first start downloads the embedding model)

# 3. web app (second terminal)
cd client
npm install
npm run dev                    # http://localhost:5173
```

Stop: `Ctrl+C` in both terminals, then `docker compose down` (data is kept; `docker compose down -v` deletes it).

Run the tests (needs MongoDB on 27018 and ChromaDB on 8000, i.e. `docker compose up -d`; uses a separate `rag2o_test` database and temporary storage):

```bash
cd server && npm test            # vector backend: ChromaDB
```

The same suite runs against MongoDB Atlas Vector Search (what production uses) with the local `atlas-local` container:

```bash
docker compose --profile atlas up -d atlas-local
cd server && npm run test:atlas  # or: npm run test:all (both backends)
```

After every deploy, run the smoke test against the live site (see TROUBLESHOOTING.md):

```bash
cd server && SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke -- https://your-app.vercel.app
```

## First use

1. On the sign-in screen choose **New company**. You become its **Company Administrator**.
2. **Access & Members** → create departments (e.g. Finance, HR) and **Invite** (email + role + departments). Member and Read-only invites get a one-time code immediately; Document Manager and Administrator invites wait in **Pending Manager Approvals** until an administrator approves them (the code is issued then). Share the code; the person chooses **Join with invite**.
3. **Upload Documents** → drop files or whole folders, choose who can access them, and watch each file go Uploaded → Queued → Processing → Indexed (or Failed, with Retry).
4. **Settings** → profile, appearance (motion, density), notifications, sessions, company policies (admins) and read-only integration status.
5. **Assistant** → ask questions. Click a citation to see the exact passage.

Upgrading from v1: existing users, companies, documents and chats are migrated automatically at API start. v1 documents keep company-wide access (as before) and can be restricted from the library; their originals were never stored, so re-upload them to enable downloads.

## Roles and permissions

| Capability | Company Administrator | Document Manager | Member | Read-only |
|---|:-:|:-:|:-:|:-:|
| Ask questions / read authorized documents | ✓ | ✓ | ✓ | ✓ |
| Download originals | ✓ | ✓ | ✓ | – |
| Upload documents | ✓ | ✓ | – | – |
| Edit access / re-index / delete a document | all | own uploads | – | – |
| Invite Members / Read-only users | ✓ | ✓ (own departments only, if allowed in Settings → Company) | – | – |
| Request Document Manager invites | ✓ | ✓ (needs admin approval) | – | – |
| Approve / reject elevated invites | ✓ (not your own request when another admin exists) | – | – | – |
| Members, roles, departments, company settings | ✓ | – | – | – |
| Retrieval Insights, Audit log | ✓ | – | – | – |

**Document access** (`accessPolicy`):
- `company`: every active member of the company.
- `restricted` (default for new uploads): company administrators, the uploader, explicitly granted users, and members of granted departments.

Rules enforced on the server for every request:
- The session cookie proves identity only. User, membership, role and departments are re-read from MongoDB on every request, so role changes, suspensions and revocations apply immediately.
- Every document query is built from `readableDocsFilter(ctx)` (`server/src/security/access.js`), which always includes the company id. IDs from the browser are never trusted; unknown, other-company and forbidden documents all return the same `404`.
- Admins cannot change their own role or suspend themselves, and the last active admin cannot be removed. Roles in registration or invite requests from users are ignored; joining an existing company requires a single-use invite bound to an email address.

## Invitation workflow

Invitations follow an explicit state machine (`server/src/services/invites.js`); every transition is one atomic conditional update, so concurrent clicks can never both succeed.

```
PENDING_ADMIN_APPROVAL ──approve──▶ APPROVED ──accept──▶ ACCEPTED
        │ └─reject─▶ REJECTED          │
        └──revoke / expire──▶ REVOKED / EXPIRED ◀──revoke / expire──┘
```

- Member and Read-only invites start `APPROVED`. Document Manager and Administrator invites start `PENDING_ADMIN_APPROVAL` and have **no code** until approved; approval re-checks the domain allow-list and existing membership.
- Codes are 12 random characters (≈60 bits), shown once, bound to the invited email, single use; only a SHA-256 hash is stored and codes never appear in logs or the audit trail.
- Managers can never invite administrators, can only add people to departments they belong to, see only their own invitations and cannot replace someone else's open invitation. At most one open invitation exists per email per company (unique index).
- Every step is audited (`invite.created/requested/approved/rejected/revoked/accepted`, denials) and the requester/approver get in-app notifications.

## Sessions

The cookie is a signed JWT carrying a random session id; a server-side `Session` record must exist and be unrevoked on every request. **Sign out** ends this browser only; **Settings → Security → Sign out of all sessions** bumps the user's token version and revokes every session. Individual browsers can be revoked from the session list. Sessions created before this version have no session id, so everyone signs in once after upgrading.

## How unauthorized content is kept out of answers

For every question (`server/src/rag/pipeline.js → answerQuestion`):

1. `retrievalScope(ctx)` reads from MongoDB the ids and current indexed versions of documents this user may read.
2. The vector store is queried with the scope as a filter (`docId $in scope`; Chroma: the company's own collection, Atlas: `collectionName` + `docId` filter fields of the index), so filtering happens inside the vector search, before ranking.
3. Every hit is checked again against the scope and the document's current `indexedVersion` (stale or replaced vectors are dropped).
4. Hits below `MIN_SIMILARITY` are dropped. If nothing remains, the LLM is **not called** and the user gets "not enough evidence".
   Exception: when the question names a document in the user's scope ("summarise 2027_Syllabus.pdf", "what's in my resume"), passages from that document (its indexed version only, same scope and version checks) are used even below the threshold, because the user asked about that file explicitly. Names are matched only against scope documents, so a file the user cannot read can never be targeted (`server/src/rag/targeting.js`).
5. Only the remaining authorized chunks are sent to Groq. Earlier turns of the conversation are only included if every document they cited is still authorized.
6. Citations are built only from those chunks. When a conversation is reopened, citations to documents the user can no longer read are replaced by "Source not available". Opening a citation calls `/documents/:id/preview`, which is authorized again.

Deleting a document removes it from the scope first, then deletes its vectors and file. Uploading a new version keeps the old version searchable until the new one is indexed and verified, then removes the old vectors.

## Supported formats

| Format | Parser | Source location kept |
|---|---|---|
| PDF | pdf-parse (pdf.js) | page number |
| DOCX | mammoth | section (Heading 1–3) |
| XLSX | exceljs | worksheet + row range; each row keeps its column names |
| CSV | csv-parse | row range; header repeated in every chunk |
| PPTX | jszip (slide XML) + speaker notes | slide number |
| JSON | built-in | key paths (`a.b[0].c: value`) |
| TXT / MD | built-in | Markdown headings as sections |

Not supported: legacy `.xls` (the only available parser has unpatched vulnerabilities for untrusted files), scanned/image-only PDFs (no OCR), encrypted files. Uploads are validated by content (magic bytes / archive structure / UTF-8), not by the browser's MIME type; disguised files, binaries, zip bombs (> 300 MB expanded) and files over `MAX_FILE_MB` are rejected.

## Document lifecycle

`uploaded → queued → processing → indexed | failed`. The **Upload Documents** page shows this lifecycle per file by polling `/documents/status`; uploads with no explicit access use the company's default (Settings → Company, `restricted` unless changed). The uploader gets an in-app notification when documents finish or fail. The upload request returns immediately (HTTP 202). A background queue in the API process stores, extracts, chunks, embeds, writes to ChromaDB, verifies the stored chunk count and only then marks the document `indexed`. Failures show a safe message and can be retried. Queued work resumes after a restart.

## API overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` (this browser) · `POST /api/auth/logout-all` · `GET /api/auth/session` · `GET /api/auth/me` · `POST /api/auth/switch-company` · `POST /api/auth/accept-invite` |
| Documents | `GET /api/documents` (search, filters, sort, pagination) · `GET /api/documents/meta` · `GET /api/documents/status?ids=` · `POST /api/documents/upload` · `GET /api/documents/:id` · `GET /:id/download` · `GET /:id/preview` · `PATCH /:id/access` · `POST /:id/reprocess` · `DELETE /:id` |
| Chat | `GET/POST /api/chat/conversations` · `GET/PATCH/DELETE /api/chat/conversations/:id` · `POST /api/chat/ask` (JSON, or SSE with `Accept: text/event-stream`) · `POST /api/chat/messages/:id/feedback` |
| Organisation | `GET/POST /api/org/groups` · `DELETE /api/org/groups/:id` · `GET /api/org/directory` · `GET /api/org/members` · `PATCH /api/org/members/:id` · `GET/POST /api/org/invites` · `POST /api/org/invites/:id/approve` · `POST /api/org/invites/:id/reject` · `DELETE /api/org/invites/:id` · `GET /api/org/audit` |
| Settings | `PATCH /api/settings/profile` · `PATCH /api/settings/preferences` · `GET /api/settings/sessions` · `DELETE /api/settings/sessions/:id` · `GET/PATCH /api/settings/company` (admin) · `GET /api/settings/system` (read-only, no secrets) |
| Notifications | `GET /api/notifications` · `POST /api/notifications/:id/read` · `POST /api/notifications/read-all` |
| Insights (admin) | `GET /api/vectors/query-stats?window=7d|30d|90d` · `GET /api/vectors/queries` (outcome, feedback, user, text filters). The older embedding/chunk endpoints (`stats`, `map`, `chunks`, `search`) remain for diagnostics but are no longer shown in the UI. |

All state-changing requests require the header `x-rag-csrf: 1`.

## Configuration

See `server/.env.example`. Required: `GROQ_API_KEY`, `JWT_SECRET`. In production also set `NODE_ENV=production`, `COOKIE_SECURE=true` (HTTPS), `CLIENT_ORIGIN`, and `TRUST_PROXY=true` behind a reverse proxy. Original files are kept in `STORAGE_DIR` (default `server/storage`, git-ignored) or, with `STORAGE_BACKEND=gridfs`, in MongoDB GridFS (use this on hosts with an ephemeral disk). In production the server refuses to start on a localhost `MONGO_URI`, a weak `JWT_SECRET`, a missing `GROQ_API_KEY`, an unknown `VECTOR_STORE`/`STORAGE_BACKEND`, an Atlas index with the wrong dimension, or a database indexed with a different vector store. Operators: see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Command-line tools

```bash
npm run ingest -- <folder> <company-slug> <admin-email> [--access company|restricted] [--group "Finance"]
npm run chroma                          # list ChromaDB collections
npm run chroma -- <collection> 5        # show stored chunks
```

## Cinematic intro

`client/src/intro/scene.js` (Three.js, lazy-loaded) plays a ~12.5 s sequence: environment → document fragments and data streams → convergence into the knowledge core → **RAG 2.O** → engineering credit → hand-over. Text is real HTML typography. It plays once per browser (`localStorage`), can be skipped (button or Esc), and can be replayed from the sign-in screen. It uses a static card for `prefers-reduced-motion`, a CSS version when WebGL is unavailable or the device renders too slowly, and a 15-second safety timeout. All GPU resources and listeners are disposed afterwards.

## Add Knowledge 3D scene

`client/src/upload/knowledgeScene.js` (Three.js, lazy-loaded only on the upload page) visualises the real state of the upload: idle, drag-over, uploading (particles stream into the core as bytes are sent), processing (orange), done (green). It renders a single still frame when reduced motion is on (OS setting or Settings → Appearance), falls back to a CSS version without WebGL, pauses when the tab is hidden or the stage scrolls out of view, caps the pixel ratio and disposes all GPU resources on exit.

## Known limitations

- The ingest queue and auth rate limiter are in-process: run one API instance (or move them to Redis/BullMQ) to scale horizontally.
- Company administrators can read every document in their company and see all questions in Retrieval Insights. This is by design.
- An answer that was already shown to a user keeps its text after their access is revoked; only its citations are redacted.
- Embeddings are English-focused (all-MiniLM-L6-v2). Changing `EMBEDDING_MODEL` requires re-indexing every document.
- No OCR (scanned PDFs fail with a clear "looks scanned" reason; options are evaluated in TROUBLESHOOTING.md), no `.xls`, no SSO/MFA, no password change, and no email delivery (invite codes are shown once to the issuer/approver; notifications are in-app only). Email addresses can't be changed because there is no verification flow.
- The theme preference (light, dark, system) is stored per device, not per account.
