process.env.MAX_FILE_MB = '100';
const fs = await import('node:fs');
const h = await import('./helpers.js');
await h.setup();
const admin = await h.registerCompany('Big', 'big@x.test', 'Big Co');
const dir = process.argv[2];
let peak = 0; setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 100).unref();
for (const f of ['big.csv', 'big.json', 'big.docx', 'big.xlsx']) {
  const t0 = Date.now();
  const r = await admin.upload([{ name: f, buffer: fs.readFileSync(`${dir}/${f}`) }], { accessPolicy: 'company' });
  // poll list while processing, to check the API stays responsive
  let slow = 0, polls = 0;
  for (;;) {
    const p0 = Date.now();
    const st = await admin.get(`/api/documents/status?ids=${r.body.results[0].docId}`);
    polls++; if (Date.now() - p0 > 2000) slow++;
    const s = st.body.items?.[0];
    if (st.status !== 200) { console.log('status call failed', st.status); break; }
    if (s.status === 'indexed' || s.status === 'failed') { console.log(f, s.status, s.error || '', 'chunks', s.chunkCount, 'secs', ((Date.now() - t0) / 1000).toFixed(0), 'slowPolls', slow, '/', polls, 'peakRSS MB', Math.round(peak / 1e6)); break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
await h.teardown();
process.exit(0);
