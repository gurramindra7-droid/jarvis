import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../components/ui.jsx';
import { prefersReducedMotion } from '../lib/appearance.js';

export const INTRO_KEY = 'rag2o.intro.v1';
export function introSeen() {
  try {
    return localStorage.getItem(INTRO_KEY) === 'done';
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    localStorage.setItem(INTRO_KEY, 'done');
  } catch {}
}

const TITLE = ['R', 'A', 'G', ' ', '2', '.', 'O'];

/**
 * Full-screen product introduction. Modes:
 *  webgl    – Three.js scene (lazy-loaded so it never delays the app bundle)
 *  fallback – CSS-only version when WebGL is unavailable or the scene fails
 *  reduced  – static title card for prefers-reduced-motion
 * The application underneath is already rendered; Skip (or Esc) hands over immediately.
 */
export default function CinematicIntro({ onDone }) {
  const mount = useRef(null);
  const sceneRef = useRef(null);
  const progress = useRef(null);
  const skipRef = useRef(null);
  const [mode, setMode] = useState(null);
  const [phase, setPhase] = useState({ title: false, credit: false });
  const [leaving, setLeaving] = useState(false);
  const doneRef = useRef(false);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    markSeen();
    setLeaving(true);
    setTimeout(() => {
      sceneRef.current?.dispose();
      sceneRef.current = null;
      onDone();
    }, 900);
  }, [onDone]);

  useEffect(() => {
    skipRef.current?.focus({ preventScroll: true });
    const reduced = prefersReducedMotion(); // OS setting or the user's Appearance preference
    const timers = [];
    const cssTimeline = (titleAt, creditAt, endAt) => {
      timers.push(setTimeout(() => setPhase((p) => ({ ...p, title: true })), Math.max(titleAt, 0)));
      timers.push(setTimeout(() => setPhase({ title: true, credit: true }), Math.max(creditAt, 0)));
      timers.push(setTimeout(finish, Math.max(endAt, 0)));
    };
    let cancelled = false;
    // Safety net: whatever happens to rendering, the intro never outlives ~15 s.
    timers.push(setTimeout(finish, 15000));
    const toFallback = (elapsedSec = 0) => {
      sceneRef.current?.dispose?.();
      sceneRef.current = null;
      setMode('fallback');
      const e = elapsedSec * 1000;
      cssTimeline(Math.min(900, 7600 - e), Math.min(2900, 9800 - e), Math.min(6000, 12500 - e));
    };

    if (reduced) {
      setMode('reduced');
      setPhase({ title: true, credit: true });
      timers.push(setTimeout(finish, 3200));
    } else {
      import('./scene.js')
        .then(({ createScene, webglAvailable }) => {
          if (cancelled) return;
          if (!webglAvailable()) throw new Error('WebGL unavailable');
          setMode('webgl');
          sceneRef.current = createScene(mount.current, {
            onPhase: (name) => {
              if (name === 'title') setPhase((p) => ({ ...p, title: true }));
              if (name === 'credit') setPhase({ title: true, credit: true });
              if (name === 'exit') finish();
            },
            onTick: (f) => {
              if (progress.current) progress.current.style.width = `${f * 100}%`;
            },
            onSlow: (elapsed) => {
              console.warn('[intro] device too slow for the 3D intro; using the lightweight version');
              toFallback(elapsed);
            },
          });
        })
        .catch((err) => {
          if (cancelled) return;
          console.warn('[intro] falling back to CSS intro:', err?.message);
          toFallback(0);
        });
    }
    const onKey = (e) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      window.removeEventListener('keydown', onKey);
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [finish]);

  return (
    <div className={`intro ${leaving ? 'leaving' : ''}`} role="dialog" aria-modal="true" aria-label="RAG 2.O introduction">
      {mode === 'fallback' || mode === 'reduced' ? (
        <div className="intro-fallback"><div className="auth-grid" /><div className="auth-orb" style={{ top: '50%' }} /></div>
      ) : null}
      <div ref={mount} style={{ position: 'absolute', inset: 0 }} aria-hidden />
      <div className="intro-vignette" />
      <div className="intro-type">
        <h1 className={`intro-title intro-sweep ${phase.title ? 'show sweep' : ''}`} aria-label="RAG 2.O">
          {TITLE.map((c, i) => (
            <span key={i} aria-hidden className={`ch ${i >= 4 ? 'accent' : ''}`} style={{ animationDelay: `${i * 70}ms`, width: c === ' ' ? '0.32em' : undefined }}>
              {c === ' ' ? ' ' : c}
            </span>
          ))}
        </h1>
        <div className="intro-sub">Enterprise Knowledge Intelligence</div>
        <div className={`intro-credit ${phase.credit ? 'show' : ''}`}>
          <div className="by">Architected &amp; Engineered by</div>
          <div className="rule" />
          <div className="name">Gurram Indrasena Yadav</div>
        </div>
      </div>
      {mode === 'webgl' && <div className="intro-progress" aria-hidden><div ref={progress} /></div>}
      <button ref={skipRef} className="intro-skip" onClick={finish}>
        Skip intro <Icon name="play" size={12} />
      </button>
    </div>
  );
}
