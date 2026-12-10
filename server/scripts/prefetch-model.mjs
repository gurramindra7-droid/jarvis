// Downloads the embedding model at build time so it ships inside the deployed build (transformers.js
// caches under node_modules). Without this, hosts with an ephemeral disk (Render free) download the
// model again after every restart, which makes cold starts slower.
// Runs from `npm install` (postinstall) only on Render (RENDER=true) or when PREFETCH_MODEL=true.
// Never fails the install: if the download fails, the server simply downloads it on first use.
if (process.env.RENDER !== 'true' && process.env.PREFETCH_MODEL !== 'true') process.exit(0);
try {
  const { warmUp } = await import('../src/rag/embedder.js');
  const t0 = Date.now();
  await warmUp();
  console.log(`[prefetch] embedding model cached in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} catch (e) {
  console.warn(`[prefetch] could not cache the embedding model (${e.message}); it will be downloaded on first use.`);
}
process.exit(0);
