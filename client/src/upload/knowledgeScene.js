// "Knowledge core" scene for the Add Knowledge workspace. Loaded lazily (it pulls in three.js).
// States: idle · drag · uploading · processing · done · error. The scene only visualises state that
// the page already knows from the real upload/processing lifecycle; it never invents progress.
import * as THREE from 'three';
import { scenePalette } from '../lib/themeColors.js';

// Colours come from the active theme tokens; setPalette() re-reads them after a theme change.
const CYAN = new THREE.Color();
const BLUE = new THREE.Color();
const ORANGE = new THREE.Color();
const GREEN = new THREE.Color();
const STATE_COLOR = { idle: CYAN, drag: CYAN, uploading: BLUE, processing: ORANGE, done: GREEN, error: ORANGE };
let BLEND = THREE.NormalBlending;
function readPalette() {
  const p = scenePalette();
  CYAN.set(p.primary);
  BLUE.set(p.info);
  ORANGE.set(p.warning);
  GREEN.set(p.success);
  // Additive light only reads on a dark background.
  BLEND = p.theme === 'dark' ? THREE.AdditiveBlending : THREE.NormalBlending;
}
readPalette();

export function createKnowledgeScene(host, { reduced = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0, 0);
  host.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0.6, 7.2);
  camera.lookAt(0, 0, 0);

  const disposables = [];
  const keep = (x) => (disposables.push(x), x);

  // Core: solid inner sphere + wireframe shell.
  const coreMat = keep(new THREE.MeshBasicMaterial({ color: CYAN.clone(), transparent: true, opacity: 0.9 }));
  const core = new THREE.Mesh(keep(new THREE.IcosahedronGeometry(0.62, 3)), coreMat);
  scene.add(core);
  const shellMat = keep(new THREE.MeshBasicMaterial({ color: CYAN.clone(), wireframe: true, transparent: true, opacity: 0.28 }));
  const shell = new THREE.Mesh(keep(new THREE.IcosahedronGeometry(1.05, 1)), shellMat);
  scene.add(shell);
  const glowMat = keep(new THREE.SpriteMaterial({ map: keep(glowTexture()), color: CYAN.clone(), transparent: true, opacity: 0.55, depthWrite: false, blending: BLEND }));
  const glow = new THREE.Sprite(glowMat);
  glow.scale.set(4.2, 4.2, 1);
  scene.add(glow);

  // Orbit rings.
  const rings = [1.7, 2.25, 2.8].map((r, i) => {
    const mat = keep(new THREE.MeshBasicMaterial({ color: (i === 1 ? BLUE : CYAN).clone(), transparent: true, opacity: 0.22 - i * 0.04 }));
    const ring = new THREE.Mesh(keep(new THREE.TorusGeometry(r, 0.008, 6, 160)), mat);
    ring.rotation.x = Math.PI / 2 + (i - 1) * 0.28;
    ring.rotation.y = (i - 1) * 0.35;
    scene.add(ring);
    return ring;
  });

  // Document particles: orbit freely, and stream into the core while uploading.
  const N = 260;
  const pos = new Float32Array(N * 3);
  const col = new Float32Array(N * 3);
  const meta = Array.from({ length: N }, () => ({
    r: 1.6 + Math.random() * 1.5,
    a: Math.random() * Math.PI * 2,
    y: (Math.random() - 0.5) * 1.6,
    s: 0.12 + Math.random() * 0.25,
    t: Math.random(), // inflow phase
  }));
  const pGeo = keep(new THREE.BufferGeometry());
  pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const pMat = keep(new THREE.PointsMaterial({ size: 0.055, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: BLEND, map: keep(glowTexture(32)), alphaTest: 0.01 }));
  const points = new THREE.Points(pGeo, pMat);
  scene.add(points);

  let state = 'idle';
  let progress = 0;
  let energy = 0; // smoothed 0..1
  let pulse = 0;
  let raf = 0;
  let running = false;
  let last = performance.now();
  let time = 0;

  function resize() {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.position.z = w / h < 0.9 ? 9 : 7.2;
    camera.updateProjectionMatrix();
    if (!running) frame(0);
  }

  function frame(dt) {
    time += dt;
    const target = { idle: 0.15, drag: 0.7, uploading: 0.55 + progress * 0.35, processing: 0.8, done: 0.35, error: 0.3 }[state] ?? 0.2;
    energy += (target - energy) * Math.min(1, dt * 3 || 1);
    pulse = Math.max(0, pulse - dt * 1.4);
    const want = STATE_COLOR[state] || CYAN;
    for (const m of [coreMat, shellMat, glowMat]) m.color.lerp(want, Math.min(1, dt * 4 || 1));

    const scale = 1 + energy * 0.12 + pulse * 0.25 + Math.sin(time * 2.2) * 0.015 * (1 + energy);
    core.scale.setScalar(scale);
    shell.scale.setScalar(1 + energy * 0.18 + pulse * 0.3);
    shell.rotation.y += dt * (0.12 + energy * 0.9);
    shell.rotation.x += dt * 0.05;
    glowMat.opacity = 0.35 + energy * 0.35 + pulse * 0.3;
    rings.forEach((r, i) => { r.rotation.z += dt * (0.05 + energy * 0.5) * (i % 2 ? -1 : 1); });

    const inflow = state === 'uploading' || state === 'drag' ? 1 : state === 'processing' ? 0.35 : 0;
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const m = meta[i];
      m.a += dt * m.s * (0.6 + energy * 1.6);
      let r = m.r;
      let y = m.y;
      if (inflow && i % 3 !== 0) {
        m.t = (m.t + dt * (0.18 + energy * 0.5) * inflow) % 1;
        const k = easeIn(m.t);
        r = m.r * (1 - k) + 0.5 * k;
        y = m.y * (1 - k);
      }
      pos[i * 3] = Math.cos(m.a) * r;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(m.a) * r;
      c.copy(i % 7 === 0 ? ORANGE : i % 2 ? CYAN : BLUE).multiplyScalar(0.55 + 0.45 * (1 - Math.min(1, (r - 0.5) / 3)));
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.color.needsUpdate = true;
    scene.rotation.y = Math.sin(time * 0.12) * 0.12;
    renderer.render(scene, camera);
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    frame(dt);
    raf = requestAnimationFrame(loop);
  }

  function start() {
    if (running || reduced) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    cancelAnimationFrame(raf);
  }

  // Pause when the tab is hidden or the canvas scrolls out of view.
  let visible = true;
  const onVis = () => (document.hidden || !visible ? stop() : start());
  document.addEventListener('visibilitychange', onVis);
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; onVis(); }) : null;
  io?.observe(host);
  const ro = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;
  ro?.observe(host);
  resize();
  if (reduced) {
    // Reduced motion: a single still frame per state change, no animation loop.
    energy = 0.3;
    frame(0.016);
  } else start();

  return {
    setState(next, p = 0) {
      if (next !== state && (next === 'done' || next === 'processing')) pulse = 1;
      state = next;
      progress = Math.max(0, Math.min(1, p));
      if (reduced) {
        energy = { idle: 0.15, drag: 0.7, uploading: 0.6, processing: 0.8, done: 0.35, error: 0.3 }[state] ?? 0.2;
        for (const m of [coreMat, shellMat, glowMat]) m.color.copy(STATE_COLOR[state] || CYAN);
        frame(0);
      }
    },
    setPalette() {
      readPalette();
      for (const m of [glowMat, pMat]) { m.blending = BLEND; m.needsUpdate = true; }
      for (const m of [coreMat, shellMat, glowMat]) m.color.copy(STATE_COLOR[state] || CYAN);
      rings.forEach((r, i) => r.material.color.copy(i === 1 ? BLUE : CYAN));
      frame(0);
    },
    setReduced(r) {
      reduced = r;
      if (r) { stop(); frame(0); } else start();
    },
    dispose() {
      stop();
      document.removeEventListener('visibilitychange', onVis);
      io?.disconnect();
      ro?.disconnect();
      disposables.forEach((d) => d.dispose?.());
      renderer.dispose();
      renderer.forceContextLoss?.();
      renderer.domElement.remove();
    },
  };
}

const easeIn = (t) => t * t * t;

function glowTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Cheap WebGL capability probe that does not keep a context alive. */
export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}
