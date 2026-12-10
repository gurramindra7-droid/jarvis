// RAG 2.O cinematic intro scene (Three.js). ~12.5 s timeline:
//  S1 0.0–2.2  environment: perspective grid, atmospheric particles, restrained lighting
//  S2 1.6–5.2  enterprise knowledge: document fragments + information streams flowing inward
//  S3 4.8–8.0  convergence into the knowledge core
//  S4 7.6      product name (HTML typography, driven by onPhase)
//  S5 9.8      engineering credit (HTML)
//  S6 11.4–12.5 push into the core and hand over to the application
// All GPU resources and listeners are released by dispose().
import * as THREE from 'three';

export const DURATION = 12.5;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const range = (t, a, b) => clamp((t - a) / (b - a));
const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeOutBack = (x) => 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2);

export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

// Seeded random so the composition is identical every time.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function docTexture(kind) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 160;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 160);
  grad.addColorStop(0, 'rgba(26,40,54,0.95)');
  grad.addColorStop(1, 'rgba(10,16,24,0.95)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 160);
  g.fillStyle = 'rgba(160,225,255,0.85)';
  g.fillRect(12, 14, 64, 7);
  g.fillStyle = 'rgba(160,210,235,0.35)';
  if (kind === 0) {
    for (let y = 32; y < 148; y += 11) g.fillRect(12, y, 104 - ((y * 7) % 38), 4);
  } else if (kind === 1) {
    g.strokeStyle = 'rgba(160,210,235,0.35)';
    for (let x = 12; x <= 116; x += 26) { g.beginPath(); g.moveTo(x, 32); g.lineTo(x, 146); g.stroke(); }
    for (let y = 32; y <= 146; y += 14) { g.beginPath(); g.moveTo(12, y); g.lineTo(116, y); g.stroke(); }
  } else {
    g.fillRect(12, 34, 104, 54);
    for (let y = 100; y < 148; y += 12) g.fillRect(12, y, 80, 4);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(190,240,255,1)');
  r.addColorStop(0.2, 'rgba(60,200,255,0.55)');
  r.addColorStop(0.55, 'rgba(30,110,200,0.12)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createScene(container, { onPhase, onTick, onEnd, onSlow }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0x020305, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x020305, 0.026);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(0, 1.2, 30);

  const isNarrow = () => container.clientWidth < 700;
  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w / h < 0.8 ? 64 : 50; // keep the composition on portrait phones
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener('resize', resize);

  const rand = rng(20251024);
  const disposables = [];
  const track = (...xs) => (disposables.push(...xs), xs[0]);

  // ---------- S1: environment ----------
  const lightAmb = new THREE.AmbientLight(0x2a4458, 0.7);
  const key = new THREE.DirectionalLight(0xdff4ff, 0.5);
  key.position.set(-6, 10, 8);
  scene.add(lightAmb, key);

  const grid = new THREE.GridHelper(140, 70, 0x3a9ccc, 0x22678c);
  grid.position.y = -5.5;
  grid.material.transparent = true;
  grid.material.opacity = 0;
  track(grid.geometry, grid.material);
  scene.add(grid);

  const PCOUNT = isNarrow() ? 450 : 900;
  const pPos = new Float32Array(PCOUNT * 3);
  for (let i = 0; i < PCOUNT; i++) {
    pPos[i * 3] = (rand() - 0.5) * 70;
    pPos[i * 3 + 1] = (rand() - 0.5) * 34 + 2;
    pPos[i * 3 + 2] = (rand() - 0.5) * 70;
  }
  const pGeo = track(new THREE.BufferGeometry());
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = track(new THREE.PointsMaterial({ color: 0x8fd8ff, size: 0.07, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);

  // ---------- S2: knowledge fragments + streams ----------
  const textures = [0, 1, 2].map((k) => track(docTexture(k)));
  const cardGeo = track(new THREE.PlaneGeometry(1.25, 1.6));
  const edgeGeo = track(new THREE.EdgesGeometry(cardGeo));
  const FCOUNT = isNarrow() ? 22 : 34;
  const fragments = [];
  const streamGroup = new THREE.Group();
  scene.add(streamGroup);
  const packetsPer = 3;
  const packetPos = new Float32Array(FCOUNT * packetsPer * 3);

  for (let i = 0; i < FCOUNT; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(rand() * 1.6 - 0.8);
    const r = 9 + rand() * 6;
    const start = new THREE.Vector3(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi) * 0.6 + 1, r * Math.sin(phi) * Math.sin(theta) * 0.8);
    const mat = track(new THREE.MeshBasicMaterial({ map: textures[i % 3], transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    const mesh = new THREE.Mesh(cardGeo, mat);
    const eMat = track(new THREE.LineBasicMaterial({ color: 0x4fd0ff, transparent: true, opacity: 0 }));
    mesh.add(new THREE.LineSegments(edgeGeo, eMat));
    mesh.position.copy(start);
    mesh.rotation.set((rand() - 0.5) * 0.9, rand() * Math.PI * 2, (rand() - 0.5) * 0.5);
    mesh.scale.setScalar(0.8 + rand() * 0.5);
    scene.add(mesh);

    // curved stream from the fragment to the core
    const mid = start.clone().multiplyScalar(0.45).add(new THREE.Vector3((rand() - 0.5) * 4, (rand() - 0.5) * 3 + 1.5, (rand() - 0.5) * 4));
    const curve = new THREE.CatmullRomCurve3([start, mid, new THREE.Vector3(0, 1, 0)]);
    const lGeo = track(new THREE.BufferGeometry().setFromPoints(curve.getPoints(48)));
    const lMat = track(new THREE.LineDashedMaterial({ color: 0x3cc8ff, dashSize: 0.35, gapSize: 0.5, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    const line = new THREE.Line(lGeo, lMat);
    line.computeLineDistances();
    streamGroup.add(line);

    fragments.push({
      mesh, mat, eMat, lMat, curve, start,
      spin: new THREE.Vector3((rand() - 0.5) * 0.4, (rand() - 0.5) * 0.6, (rand() - 0.5) * 0.3),
      delay: rand() * 1.4, // staggered arrival
      phase: rand(),
    });
  }
  const packGeo = track(new THREE.BufferGeometry());
  packGeo.setAttribute('position', new THREE.BufferAttribute(packetPos, 3));
  const packMat = track(new THREE.PointsMaterial({ color: 0xcff3ff, size: 0.16, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  scene.add(new THREE.Points(packGeo, packMat));

  // ---------- S3: knowledge core ----------
  const core = new THREE.Group();
  core.position.set(0, 1, 0);
  core.scale.setScalar(0.001);
  scene.add(core);
  const shellGeo = track(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.7, 1)));
  const shellMat = track(new THREE.LineBasicMaterial({ color: 0x6fdcff, transparent: true, opacity: 0.85 }));
  const shell = new THREE.LineSegments(shellGeo, shellMat);
  const innerGeo = track(new THREE.IcosahedronGeometry(1.05, 2));
  const innerMat = track(new THREE.MeshStandardMaterial({ color: 0x1b6f9c, emissive: 0x0b5f8f, emissiveIntensity: 0.4, metalness: 0.55, roughness: 0.28, flatShading: true, transparent: true }));
  const inner = new THREE.Mesh(innerGeo, innerMat);
  const ringGeo = track(new THREE.TorusGeometry(2.5, 0.012, 8, 160));
  const ringMat = track(new THREE.MeshBasicMaterial({ color: 0x5fd6ff, transparent: true, opacity: 0.7 }));
  const ring1 = new THREE.Mesh(ringGeo, ringMat);
  const ring2 = new THREE.Mesh(ringGeo, ringMat);
  ring1.rotation.x = Math.PI / 2.4;
  ring2.rotation.set(Math.PI / 3, Math.PI / 5, 0);
  ring2.scale.setScalar(1.22);
  const glowMat = track(new THREE.SpriteMaterial({ map: track(glowTexture()), color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(10);
  core.add(inner, shell, ring1, ring2, glow);
  const coreLight = new THREE.PointLight(0x3cc8ff, 0, 30, 1.6);
  core.add(coreLight);
  // rim light so the faceted core reads as a solid, not a flat disc
  const rim = new THREE.PointLight(0xbfeaff, 0, 20, 1.4);
  rim.position.set(3.5, 3, 4);
  core.add(rim);

  // ---------- interaction: subtle parallax ----------
  const pointer = { x: 0, y: 0 };
  const onPointer = (e) => {
    pointer.x = (e.clientX / window.innerWidth - 0.5) * 2;
    pointer.y = (e.clientY / window.innerHeight - 0.5) * 2;
  };
  window.addEventListener('pointermove', onPointer, { passive: true });

  // ---------- loop ----------
  let raf = 0;
  let last = performance.now();
  let t = 0;
  let ended = false;
  let frames = 0;
  let slowSum = 0;
  const fired = new Set();
  const fire = (name, at) => {
    if (t >= at && !fired.has(name)) {
      fired.add(name);
      onPhase?.(name);
    }
  };
  const visibility = () => {
    last = performance.now(); // pause the timeline while the tab is hidden
  };
  document.addEventListener('visibilitychange', visibility);

  const tmp = new THREE.Vector3();
  function frame() {
    const now = performance.now();
    raf = requestAnimationFrame(frame);
    if (document.hidden) return;
    const frameMs = now - last;
    const dt = Math.min(frameMs / 1000, 0.25); // wall-clock timeline; long stalls are clipped
    last = now;
    t += dt;
    // Adaptive quality: drop resolution on slow GPUs; hand over to the CSS intro if still too slow.
    if (frames < 40) {
      frames++;
      if (frames > 5) slowSum += frameMs;
      if (frames === 25) {
        const avg = slowSum / 20;
        if (avg > 110 && onSlow) {
          cancelAnimationFrame(raf);
          onSlow?.(t);
          return;
        }
        if (avg > 40) renderer.setPixelRatio(1);
      }
    }

    // S1
    const env = ease(range(t, 0, 2.2));
    grid.material.opacity = 0.7 * env * (1 - range(t, 11.6, 12.4));
    pMat.opacity = 0.75 * env;
    particles.rotation.y += dt * 0.012;
    grid.position.z = (t * 0.6) % 2;

    // S2 + S3: fragments appear, then travel along their stream into the core
    const appear = range(t, 1.6, 3.6);
    let p = 0;
    for (const f of fragments) {
      const a = ease(clamp(appear * 1.6 - f.delay * 0.4));
      const travel = ease(range(t, 4.8 + f.delay * 0.9, 7.2 + f.delay * 0.6));
      const fade = 1 - range(travel, 0.75, 1);
      f.mat.opacity = 0.9 * a * fade;
      f.eMat.opacity = 0.65 * a * fade;
      f.curve.getPoint(travel, tmp);
      f.mesh.position.copy(tmp);
      f.mesh.position.y += Math.sin(t * 0.8 + f.phase * 6) * 0.12 * (1 - travel);
      f.mesh.rotation.x += f.spin.x * dt;
      f.mesh.rotation.y += f.spin.y * dt;
      f.mesh.scale.setScalar((0.8 + f.phase * 0.5) * (1 - 0.8 * travel));
      // streams: draw in during S2, flow during S3, fade after convergence
      f.lMat.opacity = 0.5 * ease(range(t, 2.4 + f.delay * 0.5, 4.4 + f.delay * 0.5)) * (1 - range(t, 7.4, 8.6));
      f.lMat.dashOffset -= dt * 1.8;
      // packets travelling along each stream
      for (let k = 0; k < packetsPer; k++) {
        const u = (t * 0.22 + k / packetsPer + f.phase) % 1;
        f.curve.getPoint(Math.max(u, travel), tmp);
        packetPos[p++] = tmp.x;
        packetPos[p++] = tmp.y;
        packetPos[p++] = tmp.z;
      }
    }
    packGeo.attributes.position.needsUpdate = true;
    packMat.opacity = 0.9 * range(t, 3, 4.4) * (1 - range(t, 7.6, 8.6));

    // S3: the core forms
    const form = range(t, 5.2, 7.8);
    core.scale.setScalar(Math.max(0.001, easeOutBack(form)) * (1 + 0.025 * Math.sin(t * 2.4) * form));
    inner.rotation.y += dt * 0.35;
    inner.rotation.x += dt * 0.12;
    shell.rotation.y -= dt * 0.18;
    ring1.rotation.z += dt * 0.5;
    ring2.rotation.z -= dt * 0.32;
    const titleDim = 1 - 0.68 * range(t, 7.4, 8.4); // keep the name and credit readable over the core
    glowMat.opacity = 0.85 * easeOut(form) * titleDim;
    innerMat.emissiveIntensity = (0.25 + 0.65 * easeOut(form)) * titleDim;
    innerMat.opacity = 0.35 + 0.65 * titleDim;
    rim.intensity = 14 * easeOut(form) * titleDim;
    coreLight.intensity = 30 * easeOut(form) * titleDim;
    shellMat.opacity = 0.85 * easeOut(form) * titleDim;
    ringMat.opacity = 0.7 * easeOut(form) * titleDim;

    // camera: slow dolly, parallax, final push into the core (S6)
    const dolly = ease(range(t, 0, 9));
    const push = ease(range(t, 11.7, 12.5));
    const z = 30 - 12 * dolly - 13.5 * push;
    const rise = 1 - ease(range(t, 0, 4.5)); // open on a high, downward view of the grid, then settle
    camera.position.x += ((pointer.x * 1.2) * (1 - push) - camera.position.x) * 0.04;
    camera.position.y = (1.6 + 6 * rise - pointer.y * 0.8) * (1 - push) + push;
    camera.position.z = z;
    camera.lookAt(0, 1 - 3 * rise, 0);

    onTick?.(Math.min(t / DURATION, 1));
    fire('title', 7.6);
    fire('credit', 9.8);
    fire('exit', 11.6);
    if (t >= DURATION && !ended) {
      ended = true;
      onEnd?.();
    }
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(frame);

  return {
    dispose() {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', visibility);
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      });
      disposables.forEach((d) => d?.dispose?.());
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
