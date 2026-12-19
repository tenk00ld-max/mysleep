// Éléments d'interface partagés par toutes les pages.
import { hydrateArt, pixelSvg } from './pixel.js';
import { get, post } from './api.js';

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
  if (box) { box.textContent = err.message; box.hidden = false; }
  const field = err.field && form.querySelector(`[name="${err.field}"]`);
  if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
}

/** Désactive un bouton pendant une action et affiche un texte d'attente. */
export async function busy(button, waitingText, fn) {
  const label = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-busy');
  button.textContent = waitingText;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
    button.innerHTML = label;
  }
}

export const formData = (form) => Object.fromEntries(new FormData(form).entries());

export function formatDate(ms) {
  return new Date(ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Barre de navigation de l'espace connecté : avatar + bouton « Bonne nuit ». */
export async function initAppShell() {
  hydrateArt();
  const { user } = await get('/api/account/me');
  document.documentElement.dataset.accent = user.profile.accent;
  const chip = document.querySelector('[data-user-chip]');
  if (chip) {
    chip.querySelector('.chip-avatar').innerHTML = pixelSvg(user.profile.avatar, { accent: user.profile.accent, size: 28 });
    chip.querySelector('.chip-name').textContent = user.profile.displayName;
  }
  const here = location.pathname;
  document.querySelectorAll('.app-nav a:not(.user-chip)').forEach((a) => {
    if (a.pathname === here) a.setAttribute('aria-current', 'page');
  });
  document.querySelector('[data-logout]')?.addEventListener('click', async () => {
    await post('/api/auth/logout').catch(() => {});
    location.href = '/login.html?bye=1';
  });
  return user;
}

/** Si la session a expiré pendant qu'on est sur une page connectée, retour à la connexion. */
export function handleAuthError(err) {
  if (err?.status === 401) {
    location.href = '/login.html';
    return true;
  }
  return false;
}

/** Bouton « œil » pour afficher / masquer un mot de passe. */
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
}
