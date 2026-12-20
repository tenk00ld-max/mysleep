// Profil : personnalisation, sécurité (mot de passe, A2F), sessions, préférences.
import { get, patch, post, del } from './api.js';
import {
  busy, formData, formatDate, handleAuthError, initAppShell, initPasswordToggles, initPublicShell, showFormError, toast,
} from './ui.js';
import { ACCENTS, pixelSvg } from './pixel.js';
import { initHold, initSlider, initSwitch, setLoading, reveal } from './fx.js';
import { getPrefs, setPrefs } from './prefs.js';

const $ = (s) => document.querySelector(s);
const AVATAR_NAMES = { lune: 'Lune', mouton: 'Mouton', chat: 'Chat endormi', fantome: 'Fantôme', etoile: 'Étoile', oreiller: 'Oreiller' };
const TABS = ['profil', 'securite', 'sessions', 'preferences'];

let user;
let options;
let tabSlider;

/* ---------- Onglets (avec l'adresse #securite, #sessions…) ---------- */
function showTab() {
  const name = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'profil';
  TABS.forEach((t) => { $(`#tab-${t}`).hidden = t !== name; });
  document.querySelectorAll('[data-tabs] > a').forEach((a) => {
    if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  tabSlider?.refresh();
  document.querySelectorAll('[data-pref]').forEach((g) => g.slider?.refresh());
}

/* ---------- Personnalisation ---------- */
function draft() {
  const d = formData($('#form-profile'));
  return {
    avatar: d.avatar || user.profile.avatar,
    accent: d.accent || user.profile.accent,
    displayName: d.displayName,
    username: d.username,
    status: d.status,
    bio: d.bio,
  };
}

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
    label.dataset.tip = AVATAR_NAMES[a] || a;
    label.innerHTML = '<input type="radio" name="avatar"><span class="choice-art"></span><span class="visually-hidden"></span>';
    label.querySelector('input').value = a;
    label.querySelector('input').checked = a === user.profile.avatar;
    label.querySelector('.visually-hidden').textContent = AVATAR_NAMES[a] || a;
    av.append(label);
  }
  const ac = $('#accent-choices');
  for (const c of options.accents) {
    const label = document.createElement('label');
    label.className = 'choice choice--color';
    label.innerHTML = '<input type="radio" name="accent"><span class="choice-swatch"></span><span></span>';
    label.querySelector('input').value = c;
    label.querySelector('input').checked = c === user.profile.accent;
    label.querySelector('.choice-swatch').style.background = ACCENTS[c].main;
    label.querySelector('span:last-child').textContent = ACCENTS[c].label;
    ac.append(label);
  }
  $('#status').replaceChildren(...options.statuses.map((s) => new Option(s, s, false, s === user.profile.status)));
}

/* ---------- Double authentification ---------- */
function renderTotp() {
  const on = user.totpEnabled;
  $('#totp-state').innerHTML = on
    ? '<span class="badge badge--ok">Activée</span> '
    : '<span class="badge badge--warn">Désactivée</span> ';
  $('#totp-state').append(on
    ? `Il te reste ${user.recoveryLeft} code${user.recoveryLeft > 1 ? 's' : ''} de secours.`
    : 'Ton compte n’est protégé que par ton mot de passe.');
  $('#totp-off').hidden = on;
  $('#totp-on').hidden = !on;
  $('#totp-disable-panel').hidden = !on;
  if (on) { $('#totp-setup').hidden = true; $('#totp-start').hidden = false; }
}

let shownCodes = [];
function showCodes(codes) {
  shownCodes = codes;
  const list = $('#new-codes');
  list.replaceChildren(...codes.map((c) => Object.assign(document.createElement('li'), { textContent: c })));
  list.hidden = false;
  $('#codes-actions').hidden = false;
}

/* ---------- Sessions ---------- */
function describeAgent(ua) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navigateur';
  const os = /CrOS/.test(ua) ? 'Chromebook' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Appareil';
  return `${browser} sur ${os}`;
}

async function loadSessions() {
  const box = $('#sessions');
  setLoading(box);
  const { sessions } = await get('/api/account/sessions');
  box.replaceChildren(...sessions.map((s) => {
    const li = document.createElement('li');
    li.innerHTML = '<div><strong></strong> <span class="here"></span><div class="meta"></div></div><button type="button" class="btn btn--ghost btn--small" data-hold-label="Maintiens…">Coucher</button>';
    li.querySelector('strong').textContent = describeAgent(s.userAgent);
    li.querySelector('.here').textContent = s.current ? 'Cet appareil' : '';
    li.querySelector('.meta').textContent = `Ouverte le ${formatDate(s.createdAt)}, active le ${formatDate(s.lastSeen)}, IP ${s.ip}`;
    initHold(li.querySelector('button'), async () => {
      await del(`/api/account/sessions/${s.id}`);
      if (s.current) { location.href = '/login.html?bye=1'; return; }
      toast('Session couchée.', 'ok');
      loadSessions();
    }, 700);
    return li;
  }));
  reveal(box);
}

/* ---------- Préférences ---------- */
function initPreferences() {
  const sync = () => {
    const p = getPrefs();
    document.querySelectorAll('[data-pref]').forEach((group) => {
      group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === p[group.dataset.pref])));
      group.slider?.refresh();
    });
    document.querySelectorAll('[data-pref-switch]').forEach((sw) => sw.setAttribute('aria-checked', String(Boolean(p[sw.dataset.prefSwitch]))));
  };
  document.querySelectorAll('[data-pref]').forEach((group) => {
    group.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) setPrefs({ [group.dataset.pref]: b.dataset.value });
    });
  });
  document.querySelectorAll('[data-pref-switch]').forEach((sw) => {
    initSwitch(sw, (on) => setPrefs({ [sw.dataset.prefSwitch]: on }));
  });
  sync();
  document.querySelectorAll('[data-pref]').forEach((group) => {
    group.slider = initSlider(group, 'button', (b) => b.getAttribute('aria-pressed') === 'true');
  });
  document.addEventListener('ms-prefs', sync);
}

/* ---------- Démarrage ---------- */
async function main() {
  initPublicShell();
  initPasswordToggles();
  tabSlider = initSlider($('[data-tabs]'), ':scope > a', (a) => a.getAttribute('aria-current') === 'page');
  showTab();
  addEventListener('hashchange', showTab);
  initPreferences();

  try {
    await initAppShell();
    ({ user, options } = await get('/api/account/me'));
  } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  buildChoices();
  $('#displayName').value = user.profile.displayName;
  $('#username').value = user.username;
  $('#bio').value = user.profile.bio;
  $('#preview-since').textContent = `Endormi depuis le ${new Date(user.createdAt).toLocaleDateString('fr-FR', { dateStyle: 'long' })}`;
  preview();
  renderTotp();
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
      setPrefs({ accent: user.profile.accent });
      const chip = document.querySelector('[data-user-chip]');
      chip.querySelector('.chip-avatar').innerHTML = pixelSvg(user.profile.avatar, { accent: user.profile.accent, size: 26 });
      chip.querySelector('.chip-name').textContent = user.profile.displayName;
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

  // Activer l'A2F
  $('#totp-start').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try {
      const t = await busy(button, 'Préparation…', () => get('/api/account/totp/setup'));
      $('#qr').src = t.qr;
      $('#secret').textContent = t.secret;
      button.hidden = true;
      $('#totp-setup').hidden = false;
      $('#enable-code').focus();
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  });
  $('#form-totp-enable').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    showFormError(form, null);
    try {
      const res = await busy(form.querySelector('[type=submit]'), 'Vérification…', () => post('/api/account/totp/enable', formData(form)));
      form.reset();
      user = res.user;
      renderTotp();
      showCodes(res.recoveryCodes);
      toast('Double authentification activée. Range tes codes de secours !', 'ok');
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });

  // Nouveaux codes de secours
  $('#form-recovery').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    showFormError(form, null);
    try {
      const res = await busy(form.querySelector('[type=submit]'), 'Génération…', () => post('/api/account/recovery-codes', formData(form)));
      form.reset();
      showCodes(res.recoveryCodes);
      user.recoveryLeft = res.recoveryCodes.length;
      renderTotp();
      toast('Nouveaux codes générés. Les anciens ne marchent plus.', 'ok');
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });
  $('#copy-codes').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`Codes de secours MySleep\n\n${shownCodes.join('\n')}\n`); toast('Codes copiés.', 'ok'); }
    catch { toast('Copie impossible : sélectionne les codes à la main.', 'error'); }
  });

  // Désactiver l'A2F : il faut maintenir le bouton (Entrée ne suffit pas)
  $('#form-totp-disable').addEventListener('submit', (e) => {
    e.preventDefault();
    toast('Maintiens le bouton rouge pour confirmer.');
  });
  initHold($('#totp-disable'), async () => {
    const form = $('#form-totp-disable');
    showFormError(form, null);
    try {
      const res = await post('/api/account/totp/disable', formData(form));
      form.reset();
      user = res.user;
      renderTotp();
      $('#new-codes').hidden = true;
      $('#codes-actions').hidden = true;
      toast('Double authentification désactivée.', 'ok');
    } catch (err) { if (!handleAuthError(err)) showFormError(form, err); }
  });

  // Coucher toutes les sessions : il faut maintenir le bouton
  initHold($('#revoke-all'), async () => {
    await post('/api/account/sessions/revoke-all').catch(() => {});
    location.href = '/login.html?bye=1';
  }, 1400);
}

main();
