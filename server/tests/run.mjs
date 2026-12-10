// Runs the server test suite against one vector backend (cross-platform; sets env then spawns node --test).
//   node tests/run.mjs chroma   -> local MongoDB (27018) + ChromaDB (8000)      [npm test]
//   node tests/run.mjs atlas    -> atlas-local container (27019), $vectorSearch [npm run test:atlas]
// Start the services first: docker compose up -d   (and: docker compose --profile atlas up -d atlas-local)
import { spawnSync } from 'node:child_process';

const backend = process.argv[2] || 'chroma';
if (!['chroma', 'atlas'].includes(backend)) {
  console.error(`Unknown backend "${backend}". Use chroma or atlas.`);
  process.exit(2);
}
const files = ['tests/formats.test.js', 'tests/security.test.js', 'tests/platform.test.js', 'tests/migration.test.js', 'tests/production.test.js'];
console.log(`\n=== server tests · vector backend: ${backend} ===\n`);
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  stdio: 'inherit',
  env: { ...process.env, TEST_VECTOR_STORE: backend },
});
process.exit(r.status ?? 1);
