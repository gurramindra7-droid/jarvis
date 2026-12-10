// Deployment smoke test: health -> sign in -> upload a tiny text file -> wait for "indexed" -> ask a
// question about it -> expect a cited answer -> delete the file. Exits non-zero on any failure.
//
//   SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke -- https://your-app.vercel.app
//
// Use a dedicated test account that can upload (role manager or admin) in a test company. The
// credentials come from environment variables only; they are never printed.
const base = (process.argv[2] || process.env.SMOKE_URL || '').replace(/\/+$/, '');
const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
if (!base || !email || !password) {
  console.error('Usage: SMOKE_EMAIL=... SMOKE_PASSWORD=... npm run smoke -- https://your-app.vercel.app');
  process.exit(2);
}
const api = `${base}/api`;
const marker = `smoke${Date.now().toString(36)}`; // unique word so the question can only match this file
let cookie = '';
const started = Date.now();
const step = (msg) => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s] ${msg}`);
const fail = (msg) => {
  console.error(`\nSMOKE TEST FAILED: ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = 'GET', body, form, headers = {} } = {}) {
  const h = { ...headers, ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'x-rag-csrf': '1' } : {}) };
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(api + path, { method, headers: h, body: form || (body !== undefined ? JSON.stringify(body) : undefined), redirect: 'manual' });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, requestId: res.headers.get('x-request-id') };
}

// 1. health (a sleeping free-tier server can take a minute or two to wake)
step(`checking ${base}`);
let health;
for (let i = 0; i < 24; i++) {
  try {
    health = await call('/health');
    if (health.status === 200) break;
  } catch {}
  step(`not ready yet (${health?.status ?? 'no response'}), waiting…`);
  await sleep(5000);
}
if (health?.status !== 200) fail(`/api/health did not return 200 (last: ${health?.status ?? 'no response'})`);
step(`health ok: ${JSON.stringify(health.data)}`);
if (health.data.vectors && health.data.vectors.index !== 'ready') fail(`vector index is "${health.data.vectors.index}", not ready`);

// 2. sign in
const login = await call('/auth/login', { method: 'POST', body: { email, password } });
if (login.status !== 200 || !cookie) fail(`sign-in failed (${login.status}): ${login.data.error || login.text.slice(0, 120)}`);
step('signed in');

// 3. upload a tiny text file
const form = new FormData();
form.append('accessPolicy', 'restricted');
form.append('allowedGroups', '[]');
form.append('allowedUsers', '[]');
const name = `smoke-test-${marker}.txt`;
form.append('files', new Blob([`Smoke test document. The deployment verification codeword is ${marker}. It confirms that uploads, indexing and answers work.`], { type: 'text/plain' }), name);
form.append('paths', `_smoke/${name}`);
const up = await call('/documents/upload', { method: 'POST', form });
const item = up.data.results?.[0] || up.data.items?.[0];
if (up.status >= 300 || !item?.docId) fail(`upload failed (${up.status}): ${up.data.error || JSON.stringify(up.data).slice(0, 200)}`);
const docId = item.docId;
step(`uploaded ${name}`);

let exitCode = 0;
try {
  // 4. wait until indexed (= searchable)
  let st;
  for (let i = 0; i < 60; i++) {
    st = (await call(`/documents/status?ids=${docId}`)).data.items?.[0];
    if (st?.status === 'indexed' || st?.status === 'failed') break;
    await sleep(3000);
  }
  if (st?.status !== 'indexed') throw new Error(`document did not index (status ${st?.status}${st?.error ? `: ${st.error}` : ''})`);
  step(`indexed (${st.chunkCount} chunk${st.chunkCount === 1 ? '' : 's'})`);

  // 5. ask and expect a cited answer from this file
  const ask = await call('/chat/ask', { method: 'POST', body: { question: `What is the deployment verification codeword ${marker}?` } });
  const msg = ask.data.message;
  if (ask.status !== 200 || !msg) throw new Error(`ask failed (${ask.status}): ${ask.data.error || ''} ${ask.data.requestId ? `(Ref ${ask.data.requestId})` : ''}`);
  if (msg.status !== 'answered') throw new Error(`expected an answer, got status "${msg.status}"`);
  if (!msg.sources?.some((x) => String(x.docId) === String(docId))) throw new Error('the answer did not cite the uploaded file');
  step(`answered with ${msg.sources.length} citation(s)`);
  if (ask.data.conversation?.id) await call(`/chat/conversations/${ask.data.conversation.id}`, { method: 'DELETE' });
} catch (e) {
  console.error(`\nSMOKE TEST FAILED: ${e.message}`);
  exitCode = 1;
} finally {
  // 6. clean up
  const del = await call(`/documents/${docId}`, { method: 'DELETE' });
  step(del.status === 200 ? 'cleaned up the test file' : `could not delete the test file (${del.status}); remove _smoke/${name} by hand`);
  await call('/auth/logout', { method: 'POST' });
}
if (!exitCode) step('SMOKE TEST PASSED');
process.exit(exitCode);
