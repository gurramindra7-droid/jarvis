// Appearance preferences (theme, motion, density). Motion and density are stored per user on the
// server; theme is stored on this device. A local copy lets them apply instantly on load (before
// sign-in). They only affect presentation. index.html applies the theme before React loads, using
// the same storage key and rules as resolveTheme() below, so there is no flash of the wrong theme.
const KEY = 'rag2o.appearance.v1';
const DEFAULTS = { theme: 'system', motion: 'system', density: 'comfortable' };
const THEMES = ['system', 'light', 'dark'];
const listeners = new Set();

function read() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}
let current = read();

const systemReduced = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const systemDark = () => Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);

/** True when animation should be minimised: the user chose "reduce", or chose "system" and the OS asks for it. */
export function prefersReducedMotion() {
  if (current.motion === 'reduce') return true;
  if (current.motion === 'full') return false;
  return systemReduced();
}

/** The theme actually shown: "light" or "dark". */
export function resolveTheme() {
  if (current.theme === 'light' || current.theme === 'dark') return current.theme;
  return systemDark() ? 'dark' : 'light';
}

export function getAppearance() {
  return current;
}

export function applyAppearance(prefs = {}) {
  current = {
    ...current,
    ...(THEMES.includes(prefs.theme) ? { theme: prefs.theme } : {}),
    ...(prefs.motion ? { motion: prefs.motion } : {}),
    ...(prefs.density ? { density: prefs.density } : {}),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {}
  const root = document.documentElement;
  const theme = resolveTheme();
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.dataset.motion = prefersReducedMotion() ? 'reduce' : 'full';
  root.dataset.density = current.density;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue('--bg').trim() || meta.content;
  listeners.forEach((fn) => fn(current));
}

/** Subscribe to changes (preference edits or OS setting changes). Returns an unsubscribe function. */
export function onAppearanceChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => applyAppearance({}));
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyAppearance({}));
applyAppearance({});
