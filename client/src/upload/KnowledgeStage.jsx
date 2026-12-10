import { useEffect, useRef, useState } from 'react';
import { onAppearanceChange, prefersReducedMotion } from '../lib/appearance.js';

/**
 * Visual stage for the upload workspace: a lazy-loaded Three.js "knowledge core", with a CSS
 * fallback when WebGL is unavailable or fails. Purely decorative (aria-hidden); all state and
 * progress are announced by the page's own text.
 */
export default function KnowledgeStage({ state, progress }) {
  const host = useRef(null);
  const scene = useRef(null);
  const [mode, setMode] = useState('loading'); // loading | webgl | fallback

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mod = await import('./knowledgeScene.js');
        if (cancelled) return;
        if (!mod.webglAvailable()) return setMode('fallback');
        scene.current = mod.createKnowledgeScene(host.current, { reduced: prefersReducedMotion() });
        setMode('webgl');
      } catch (e) {
        console.warn('3D stage unavailable, using the 2D fallback:', e.message);
        if (!cancelled) setMode('fallback');
      }
    })();
    const off = onAppearanceChange(() => {
      scene.current?.setReduced(prefersReducedMotion());
      scene.current?.setPalette();
    });
    return () => {
      cancelled = true;
      off();
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    scene.current?.setState(state, progress);
  }, [state, progress, mode]);

  return (
    <div className={`kstage s-${state}`} aria-hidden="true">
      <div className="kstage-canvas" ref={host} />
      {mode !== 'webgl' && (
        <div className="kstage-fallback">
          <div className="kf-ring r1" /><div className="kf-ring r2" /><div className="kf-core" />
        </div>
      )}
    </div>
  );
}
