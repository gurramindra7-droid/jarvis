// Reads colour tokens from the active theme so canvas/WebGL code never hard-codes colours.
// Values come from styles.css (:root[data-theme=...]); call again after a theme change.

/** Current value of a CSS custom property on <html>, e.g. token('--primary') -> "#2c7a4b". */
export function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** "light" | "dark" — the theme currently applied. */
export function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** Snapshot of the tokens the 3D scenes use. Opaque colours only (no rgba). */
export function scenePalette() {
  return {
    theme: currentTheme(),
    bg: token('--scene-bg'),
    paper: token('--scene-paper'),
    edge: token('--scene-edge'),
    light: token('--scene-light'),
    text: token('--text'),
    text3: token('--text-3'),
    primary: token('--primary'),
    accent: token('--accent-fill'),
    success: token('--success'),
    warning: token('--warning'),
    info: token('--info'),
  };
}
