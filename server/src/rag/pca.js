// Tiny PCA (top-2 components via power iteration) to project 384-dim embeddings
// onto a 2D map. No dependencies; fine for a few thousand chunks.

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
function normalize(v) {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function topComponent(X, iters = 100) {
  const d = X[0].length;
  let v = normalize(Array.from({ length: d }, (_, i) => Math.sin(i + 1))); // deterministic start
  for (let it = 0; it < iters; it++) {
    const next = new Array(d).fill(0);
    for (const row of X) {
      const p = dot(row, v);
      for (let j = 0; j < d; j++) next[j] += p * row[j];
    }
    v = normalize(next);
  }
  return v;
}

/** Fit PCA on vectors. Returns { project(vec) -> [x, y] }. */
export function fitPCA(vectors) {
  const d = vectors[0].length;
  const mean = new Array(d).fill(0);
  for (const v of vectors) for (let j = 0; j < d; j++) mean[j] += v[j] / vectors.length;
  const X = vectors.map((v) => v.map((x, j) => x - mean[j]));

  const pc1 = topComponent(X);
  // deflate: remove pc1 direction, then find pc2
  const X2 = X.map((row) => {
    const p = dot(row, pc1);
    return row.map((x, j) => x - p * pc1[j]);
  });
  const pc2 = vectors.length > 2 ? topComponent(X2) : new Array(d).fill(0);

  return {
    project(vec) {
      const c = vec.map((x, j) => x - mean[j]);
      return [dot(c, pc1), dot(c, pc2)];
    },
  };
}
