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
| Build Command | `npm ci --omit=dev` |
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
```
Deploy, then open `https://rag2o-api.onrender.com/api/health` → `{"mongo":true,"chroma":true}` ("chroma" = the vector store, Atlas in this setup).

## 5. Vercel (frontend)
1. In `client/vercel.json` replace `rag2o-api.onrender.com` with your Render URL, commit, push.
2. vercel.com → Add New Project → import the `RAG` repo.
3. Root Directory: `client`. Framework: Vite (auto). Build `npm run build`, output `dist`. No environment variables.
4. Deploy → copy the `https://….vercel.app` URL.

## 6. Connect them
Render → Environment → set `CLIENT_ORIGIN` to the Vercel URL → save (redeploys).
Open the Vercel URL → **New company** → upload a document → ask a question.

## Free-tier limits to know
- **Cold start:** Render free sleeps after 15 min idle; the first request takes ~1 minute (plus loading the embedding model). Open the site a few minutes before a demo or interview.
- **Uploaded originals are temporary:** Render's free disk is wiped on restart/redeploy. Questions and citations keep working (text and vectors live in Atlas/Chroma), but **Download** of the original file stops working after a restart. Let indexing finish before leaving.
- **512 MB RAM:** very large PDFs/spreadsheets can crash indexing. Keep MAX_FILE_MB small. If logs show "out of memory", this stack needs a bigger instance (see DEPLOY.md for the single-server option).
- **Uploads through Vercel:** test one ~5 MB file after deploying. If large uploads fail with 413, lower MAX_FILE_MB.
- **Chroma Cloud** starts with $5 of free credit — plenty for a demo.
