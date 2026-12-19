// Profil : personnalisation, mot de passe, double authentification, sessions.
import { get, patch, post, del } from './api.js';
import { busy, formData, formatDate, handleAuthError, initAppShell, showFormError, toast } from './ui.js';
import { ACCENTS, pixelSvg } from './pixel.js';

const $ = (s) => document.querySelector(s);
const AVATAR_NAMES = { lune: 'Lune', mouton: 'Mouton', chat: 'Chat endormi', fantome: 'Fantôme', etoile: 'Étoile', oreiller: 'Oreiller' };

let user;
let options;

function draft() {
  const form = $('#form-profile');
  const d = formData(form);
  return {
    avatar: d.avatar || user.profile.avatar,
    accent: d.accent || user.profile.accent,
    displayName: d.displayName,
    username: d.username,
    status: d.status,
    bio: d.bio,
  };
}

// Aperçu en direct de la carte de profil.
function preview() {
  const p = draft();
  document.documentElement.dataset.accent = p.accent;
  $('#preview-avatar').innerHTML = pixelSvg(p.avatar, { accent: p.accent, size: 96 });
  $('#preview-name').textContent = p.displayName || '…';
  $('#preview-handle').textContent = `@${p.username}`;
  $('#preview-status').textContent = `Zz ${p.status}`;
  $('#preview-bio').textContent = p.bio;
  $('#bio-count').textContent = `${p.bio.length} / 160`;
  document.querySelectorAll('#avatar-choices .choice').forEach((label) => {
    label.querySelector('.choice-art').innerHTML = pixelSvg(label.dataset.avatar, { accent: p.accent, size: 40 });
  });
}

function buildChoices() {
  const av = $('#avatar-choices');
  for (const a of options.avatars) {
    const label = document.createElement('label');
    label.className = 'choice';
    label.dataset.avatar = a;
    label.title = AVATAR_NAMES[a] || a;
    label.innerHTML = `<input type="radio" name="avatar"><span class="choice-art"></span><span class="visually-hidden"></span>`;
    label.querySelector('input').value = a;
    label.querySelector('input').checked = a === user.profile.avatar;
    label.querySelector('.visually-hidden').textContent = AVATAR_NAMES[a] || a;
    av.append(label);
  }
  const ac = $('#accent-choices');
  for (const c of options.accents) {
    const label = document.createElement('label');
    label.className = 'choice choice--color';
    label.innerHTML = `<input type="radio" name="accent"><span class="choice-swatch"></span><span></span>`;
    label.querySelector('input').value = c;
    label.querySelector('input').checked = c === user.profile.accent;
    label.querySelector('.choice-swatch').style.background = ACCENTS[c].main;
    label.querySelector('span:last-child').textContent = ACCENTS[c].label;
    ac.append(label);
  }
  const sel = $('#status');
  sel.replaceChildren(...options.statuses.map((s) => new Option(s, s, false, s === user.profile.status)));
}

function fill() {
  $('#displayName').value = user.profile.displayName;
  $('#username').value = user.username;
  $('#bio').value = user.profile.bio;
  $('#preview-since').textContent = `Endormi depuis le ${new Date(user.createdAt).toLocaleDateString('fr-FR', { dateStyle: 'long' })}`;
  $('#totp-state').textContent = user.totpEnabled
    ? `Activée. Il te reste ${user.recoveryLeft} code${user.recoveryLeft > 1 ? 's' : ''} de secours.${user.google ? ' Ton compte Google est aussi relié.' : ''}`
    : 'Désactivée.';
}

function describeAgent(ua) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navigateur';
  const os = /CrOS/.test(ua) ? 'Chromebook' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Appareil';
  return `${browser} sur ${os}`;
}

async function loadSessions() {
  const { sessions } = await get('/api/account/sessions');
  $('#sessions').replaceChildren(...sessions.map((s) => {
    const li = document.createElement('li');
    li.innerHTML = `<div><strong></strong> <span class="here"></span><div class="meta"></div></div><button type="button" class="btn btn--ghost btn--small">Coucher</button>`;
    li.querySelector('strong').textContent = describeAgent(s.userAgent);
    li.querySelector('.here').textContent = s.current ? 'Cet appareil' : '';
    li.querySelector('.meta').textContent = `Ouverte le ${formatDate(s.createdAt)}, active le ${formatDate(s.lastSeen)}, IP ${s.ip}`;
    li.querySelector('button').addEventListener('click', async () => {
      await del(`/api/account/sessions/${s.id}`);
      if (s.current) { location.href = '/login.html?bye=1'; return; }
      toast('Session fermée.', 'ok');
      loadSessions();
    });
    return li;
  }));
}

async function main() {
  try {
    await initAppShell();
    ({ user, options } = await get('/api/account/me'));
  } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  buildChoices();
  fill();
  preview();
  $('#form-profile').addEventListener('input', preview);
  $('#form-profile').addEventListener('change', preview);
  loadSessions().catch((err) => handleAuthError(err) || toast(err.message, 'error'));

  $('#form-profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    showFormError(form, null);
    try {
      const res = await busy(form.querySelector('[type=submit]'), 'Enregistrement…', () => patch('/api/account/profile', draft()));
      user = res.user;
      await initAppShell();
      toast('Profil enregistré.', 'ok');
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });

  $('#form-password').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    showFormError(form, null);
    const d = formData(form);
    if (d.next !== d.confirm) return showFormError(form, { message: 'Les deux mots de passe ne sont pas identiques.', field: 'confirm' });
    try {
      const res = await busy(form.querySelector('[type=submit]'), 'Changement…', () => post('/api/account/password', d));
      form.reset();
      toast(`Mot de passe changé. ${res.closedSessions} autre${res.closedSessions > 1 ? 's' : ''} session${res.closedSessions > 1 ? 's' : ''} fermée${res.closedSessions > 1 ? 's' : ''}.`, 'ok');
      loadSessions();
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });

  $('#form-recovery').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    showFormError(form, null);
    try {
      const res = await busy(form.querySelector('[type=submit]'), 'Génération…', () => post('/api/account/recovery-codes', formData(form)));
      form.reset();
      const list = $('#new-codes');
      list.replaceChildren(...res.recoveryCodes.map((c) => Object.assign(document.createElement('li'), { textContent: c })));
      list.hidden = false;
      user.recoveryLeft = res.recoveryCodes.length;
      fill();
      toast('Nouveaux codes générés. Les anciens ne marchent plus.', 'ok');
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });

  $('#revoke-all').addEventListener('click', async (e) => {
    if (!confirm('Fermer toutes les sessions, y compris celle-ci ? Tu devras te reconnecter partout.')) return;
    await busy(e.currentTarget, 'Extinction des feux…', () => post('/api/account/sessions/revoke-all')).catch(() => {});
    location.href = '/login.html?bye=1';
  });
}

main();
