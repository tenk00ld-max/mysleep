// Préférences d'affichage, gardées dans le navigateur (localStorage).
const KEY = 'ms-prefs';
const DEFAULTS = { theme: 'auto', light: true, glass: true, motion: 'auto', accent: null, pocket: true };

export function getPrefs() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}

const systemTheme = () => (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
export const effectiveTheme = (p = getPrefs()) => (p.theme === 'auto' ? systemTheme() : p.theme);

export function applyPrefs(p = getPrefs()) {
  const root = document.documentElement;
  root.dataset.theme = effectiveTheme(p);
  if (p.accent) root.dataset.accent = p.accent;
  if (p.light) delete root.dataset.light; else root.dataset.light = 'off';
  if (p.glass) delete root.dataset.glass; else root.dataset.glass = 'off';
  if (p.motion === 'auto') delete root.dataset.motion; else root.dataset.motion = p.motion;
  document.querySelectorAll('[data-theme-toggle]').forEach((sw) => {
    sw.setAttribute('aria-checked', String(root.dataset.theme === 'dark'));
  });
  document.dispatchEvent(new CustomEvent('ms-prefs', { detail: p }));
}

export function setPrefs(changes) {
  const p = { ...getPrefs(), ...changes };
  localStorage.setItem(KEY, JSON.stringify(p));
  applyPrefs(p);
  return p;
}

export function toggleTheme() {
  return setPrefs({ theme: effectiveTheme() === 'dark' ? 'light' : 'dark' });
}

matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  if (getPrefs().theme === 'auto') applyPrefs();
});
