// Éléments d'interface partagés par toutes les pages.
import { initGameboy } from './gameboy.js';
import { hydrateArt, avatarHtml } from './pixel.js';
import { get, post } from './api.js';
import { applyPrefs, setPrefs, toggleTheme, effectiveTheme } from './prefs.js';
import {
  initSpotlight, initMagnetic, initSlider, initMenu, initSearch, initTips, initSwitch,
} from './fx.js';

/** Où aller après la connexion : le tableau de bord, ou la page Premium si on venait de là. */
export function afterAuthUrl() {
  const next = sessionStorage.getItem('ms-after-signup');
  sessionStorage.removeItem('ms-after-signup');
  return next && /^\/[a-z]/.test(next) ? next : '/app/dashboard.html';
}

/** Affiche un message court en bas de l'écran. */
export function toast(message, kind = 'info') {
  let box = document.querySelector('.toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toasts';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.classList.add('is-leaving'), 3800);
  setTimeout(() => el.remove(), 4200);
}

/** Affiche une erreur sous un formulaire et met en avant le champ concerné. */
export function showFormError(form, err) {
  const box = form.querySelector('.form-error');
  form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
  if (!err) {
    if (box) { box.textContent = ''; box.hidden = true; }
    return;
  }
  if (box) {
    box.hidden = true;
    void box.offsetWidth; // relance la petite secousse
    box.textContent = err.message;
    box.hidden = false;
  }
  const field = err.field && form.querySelector(`[name="${err.field}"]`);
  if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
}

/**
 * Pendant une action, le bouton se change en barre de progression,
 * puis reprend sa forme (avec une coche si tout s'est bien passé).
 */
export async function busy(button, waitingText, fn) {
  // Couleur du texte du bouton AVANT de le désactiver (sert au texte d'attente et à la coche).
  button.style.setProperty('--busy-fg', getComputedStyle(button).color);
  button.dataset.busy = waitingText;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const oldLabel = button.getAttribute('aria-label');
  button.setAttribute('aria-label', waitingText);
  const fill = document.createElement('span');
  fill.className = 'btn-fill';
  button.append(fill);
  button.classList.remove('is-done-ok');
  button.classList.add('is-progress');
  let p = 0.08;
  button.style.setProperty('--progress', String(p));
  const timer = setInterval(() => {
    p += (0.9 - p) * 0.12;
    button.style.setProperty('--progress', String(p));
  }, 120);
  let ok = false;
  try {
    const result = await fn();
    ok = true;
    return result;
  } finally {
    clearInterval(timer);
    button.style.setProperty('--progress', '1');
    await new Promise((r) => setTimeout(r, 220));
    button.classList.remove('is-progress');
    fill.remove();
    delete button.dataset.busy;
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (oldLabel) button.setAttribute('aria-label', oldLabel); else button.removeAttribute('aria-label');
    if (ok) {
      button.classList.add('is-done-ok');
      setTimeout(() => button.classList.remove('is-done-ok'), 900);
    }
  }
}

export const formData = (form) => Object.fromEntries(new FormData(form).entries());

export function formatDate(ms) {
  return new Date(ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Si la session a expiré pendant qu'on est sur une page connectée, retour à la connexion. */
export function handleAuthError(err) {
  if (err?.status === 401) {
    location.href = '/login.html';
    return true;
  }
  return false;
}

/** Bouton « Voir » pour les mots de passe + avertissement Verr. Maj. */
export function initPasswordToggles(root = document) {
  root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    const input = root.querySelector(`#${btn.dataset.togglePassword}`);
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.textContent = show ? 'Cacher' : 'Voir';
    });
  });
  root.querySelectorAll('input[type=password]').forEach((input) => {
    const warn = document.createElement('p');
    warn.className = 'caps-warning';
    warn.textContent = 'Attention : la touche Verr. Maj est activée.';
    warn.hidden = true;
    warn.setAttribute('role', 'status');
    (input.closest('.input-row') || input).after(warn);
    const check = (e) => { if (e.getModifierState) warn.hidden = !e.getModifierState('CapsLock'); };
    input.addEventListener('keydown', check);
    input.addEventListener('keyup', check);
    input.addEventListener('blur', () => { warn.hidden = true; });
  });
}

/** Interrupteurs jour / nuit de l'en-tête. */
function initThemeSwitches() {
  document.querySelectorAll('[data-theme-toggle]').forEach((sw) => {
    sw.setAttribute('aria-checked', String(effectiveTheme() === 'dark'));
    initSwitch(sw, (on) => setPrefs({ theme: on ? 'dark' : 'light' }));
  });
  addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 't' || e.key === 'T')) { e.preventDefault(); toggleTheme(); }
  });
}

/** Ce qui est commun à toutes les pages (publiques et connectées). */
let shellReady = false;
/**
 * Déjà connecté (ex. « Rester connecté ») : les boutons « Se réveiller » / « Créer mon compte »
 * des pages publiques mènent directement à l'espace, sans repasser par la connexion.
 */
function showSignedIn() {
  get('/api/auth/state').then((s) => {
    if (s.stage !== 'full') return;
    document.querySelectorAll('a[href="login.html"], a[href="/login.html"], a[href="signup.html"], a[href="/signup.html"]').forEach((a) => {
      const login = a.getAttribute('href').includes('login');
      a.setAttribute('href', '/app/dashboard.html');
      if (a.dataset.btn) return; // bouton Start de la console : seul le lien change
      const icon = a.querySelector('.btn-icon');
      a.textContent = login ? 'Mes appareils' : 'Mon espace';
      if (icon) a.prepend(icon);
    });
  }).catch(() => { /* hors ligne : on garde les liens d'origine */ });
}

export function initPublicShell() {
  if (shellReady) return;
  shellReady = true;
  applyPrefs();
  document.querySelectorAll('.app-nav > a').forEach((a) => {
    if (a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
  });
  hydrateArt();
  initSpotlight();
  initMagnetic();
  initThemeSwitches();
  initGameboy();
  initTips();
  showSignedIn();
  const nav = document.querySelector('.site-nav');
  if (nav) initSlider(nav, ':scope > a:not(.btn)', (a) => a.getAttribute('aria-current') === 'page');
  addEventListener('offline', () => toast('Connexion Internet perdue. MySleep réessaiera dès son retour.', 'error'));
  addEventListener('online', () => toast('Connexion Internet retrouvée.', 'ok'));
}

const SEARCH_ENTRIES = [
  { label: 'Mes appareils', hint: 'Tableau de bord', href: '/app/dashboard.html', keywords: 'accueil ordinateur machine pc telephone' },
  { label: 'Installer MySleep', hint: 'Windows, Mac, Linux, Android', href: '/app/download.html', keywords: 'telecharger windows programme agent android telephone apk mac linux chromebook iphone' },
  { label: 'Profil', hint: 'Avatar, couleur, bio', href: '/app/profile.html#profil', keywords: 'avatar pseudo nom couleur' },
  { label: 'Sécurité', hint: 'Mot de passe, A2F', href: '/app/profile.html#securite', keywords: 'mot de passe a2f double authentification 2fa' },
  { label: 'Sessions actives', hint: 'Appareils connectés', href: '/app/profile.html#sessions', keywords: 'appareils deconnecter' },
  { label: 'Préférences', hint: 'Thème, effets', href: '/app/profile.html#preferences', keywords: 'theme clair sombre animations lumiere verre' },
  { label: 'Changer de thème', hint: 'Alt + T', action: () => toggleTheme(), keywords: 'clair sombre jour nuit blanc noir' },
  { label: 'Bonne nuit', hint: 'Se déconnecter', action: () => logout(), keywords: 'deconnexion quitter' },
];

async function logout() {
  await post('/api/auth/logout').catch(() => {});
  location.href = '/login.html?bye=1';
}

/** En-tête de l'espace connecté : navigation, recherche, menu du compte. */
export async function initAppShell() {
  initPublicShell(); // sans effet si déjà fait

  const search = document.querySelector('[data-search]');
  if (search && !search.dataset.ready) { search.dataset.ready = '1'; initSearch(search, SEARCH_ENTRIES); }

  const chip = document.querySelector('[data-user-chip]');
  const menu = document.querySelector('[data-user-menu]');
  if (chip && menu && !chip.dataset.ready) {
    chip.dataset.ready = '1';
    initMenu(chip, menu);
    menu.querySelector('[data-menu-theme]')?.addEventListener('click', () => toggleTheme());
    menu.querySelector('[data-logout]')?.addEventListener('click', logout);
  }

  const { user } = await get('/api/account/me');
  setPrefs({ accent: user.profile.accent });
  if (chip) {
    chip.querySelector('.chip-avatar').innerHTML = avatarHtml(user.profile, 26);
    chip.querySelector('.chip-name').textContent = user.profile.displayName;
  }
  markPremium(user);
  return user;
}

/** Le bouton doré de l'en-tête devient « Premium » sombre pour les abonnés. */
export function markPremium(user) {
  const premium = user.plan?.id === 'premium';
  document.querySelectorAll('[data-premium-link]').forEach((a) => {
    a.classList.toggle('is-member', premium);
    if (premium) {
      a.href = '/app/profile.html#abonnement';
      a.setAttribute('aria-label', 'Mon abonnement Premium');
    }
  });
}
