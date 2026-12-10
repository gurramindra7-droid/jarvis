# Deploy: backend on Render, frontend on Vercel (free)

```
Browser ──► your-app.vercel.app ──/api/*──► your-api.onrender.com ──► MongoDB Atlas (users, docs, chats)
              (React build)        (Vercel rewrite)        │
                                                           └──► Chroma Cloud (vectors)
```
The browser only ever talks to the Vercel domain. Vercel forwards `/api/*` to Render (client/vercel.json),
so the session cookie stays first-party and SameSite=Lax + CSRF work unchanged. Do NOT set VITE_API_URL.

## 1. MongoDB Atlas (free M0)
1. cloud.mongodb.com → create a free **M0** cluster.
2. Database Access → add a user + password.
3. Network Access → add `0.0.0.0/0` (Render's free tier has no fixed IP).
4. Connect → Drivers → copy the URI and add the database name:
   `mongodb+srv://USER:PASS@cluster0.xxxxx.mongodb.net/company_rag?retryWrites=true&w=majority`

## 2. Vectors: MongoDB Atlas Vector Search (no extra service)
Set `VECTOR_STORE=atlas` on Render. On start the API creates the `vector_chunks` collection and a
vector search index named `chunk_vectors` in the same Atlas database (free clusters allow 3 such indexes; this uses 1).
The index takes about a minute to become ready after the first start.

If the logs say it could not create the index automatically, create it by hand:
Atlas → your cluster → **Search & Vector Search** → **Create Search Index** → **Vector Search** → JSON editor,
database `company_rag`, collection `vector_chunks`, index name `chunk_vectors`:
```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 384, "similarity": "cosine" },
    { "type": "filter", "path": "collectionName" },
    { "type": "filter", "path": "docId" },
    { "type": "filter", "path": "version" }
  ]
}
```
(Chroma Cloud still works instead: leave VECTOR_STORE unset and set CHROMA_API_KEY / CHROMA_TENANT / CHROMA_DATABASE.)

## 3. Push the code
Commit everything (including client/vercel.json and the server changes) and push to GitHub.

## 4. Render (backend)
New → Web Service → connect the `RAG` repo.
| Setting | Value |
|---|---|
| Root Directory | `server` |
| Runtime | Node |
| Build Command | `npm ci --omit=dev` (also caches the embedding model into the build, so restarts don't re-download it) |
| Start Command | `node --max-old-space-size=400 src/index.js` |
| Instance type | Free |
| Health Check Path | `/api/health` |

Environment variables:
```
NODE_VERSION=22
NODE_ENV=production
TRUST_PROXY=true
COOKIE_SECURE=true
CLIENT_ORIGIN=https://YOUR-APP.vercel.app      (fill in after step 5)
MONGO_URI=<Atlas URI from step 1>
JWT_SECRET=<openssl rand -base64 48>
GROQ_API_KEY=<your Groq key>
GROQ_MODEL=openai/gpt-oss-120b
VECTOR_STORE=atlas
EMBEDDING_MODEL=Xenova/all-MiniLM-L6-v2
EMBEDDING_DTYPE=q8
MAX_FILE_MB=10
INGEST_CONCURRENCY=1
STORAGE_BACKEND=gridfs     (originals in MongoDB: Render's disk is wiped on every restart)
EMBED_BATCH=16
```
The server refuses to start (one `[config] FATAL` / `[startup] FATAL` line per problem) if a required
variable is missing or wrong. **Use a separate database for local development**: a laptop pointed at this
database with a different `VECTOR_STORE` would process production uploads into its own vector store.
Deploy, then open `https://rag2o-api.onrender.com/api/health` → `{"mongo":true,"chroma":true,"vectors":{"backend":"atlas","index":"ready"},"storage":"gridfs",…}`.
`index` must be `ready` (it is `building` for about a minute after the first start, `missing` if it could not be created).

## 5. Vercel (frontend)
1. In `client/vercel.json` replace `rag2o-api.onrender.com` with your Render URL, commit, push.
2. vercel.com → Add New Project → import the `RAG` repo.
3. Root Directory: `client`. Framework: Vite (auto). Build `npm run build`, output `dist`. No environment variables.
4. Deploy → copy the `https://….vercel.app` URL.

## 6. Connect them
Render → Environment → set `CLIENT_ORIGIN` to the Vercel URL → save (redeploys).
Open the Vercel URL → **New company** → upload a document → ask a question.

## 7. After every deploy: smoke test
Create a test account (manager or admin) in a test company once, then after each deploy run, from `server/`:
```bash
SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke -- https://YOUR-APP.vercel.app
```
It checks health, signs in, uploads a tiny file, waits until it is searchable, asks about it, expects a cited answer and deletes the file.

## Free-tier limits to know
- **Cold start:** Render free sleeps after 15 min idle; the first request takes ~1 minute (plus loading the embedding model). Open the site a few minutes before a demo or interview.
- **Uploaded originals:** Render's free disk is wiped on restart/redeploy, so set `STORAGE_BACKEND=gridfs` (originals are kept in Atlas, counted against its 512 MB). Files uploaded before the switch that were only on Render's disk must be uploaded again.
- **512 MB RAM:** with `EMBED_BATCH=16` a 10 MB text PDF peaks around 310 MB and a 60,000-row spreadsheet around 210 MB (measured with `scripts/measure-ingest-memory.mjs`). If an ingest is killed twice it ends as "failed" with a retry button instead of staying "processing".
- **Cold start:** the web app shows "Waking up the server…" and retries safe requests automatically for about a minute.
- **Uploads through Vercel:** test one ~5 MB file after deploying. If large uploads fail with 413, lower MAX_FILE_MB.
- **Chroma Cloud** starts with $5 of free credit — plenty for a demo.
