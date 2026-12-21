// Profil : personnalisation, sécurité (mot de passe, A2F), sessions, préférences.
import { get, patch, post, del, api } from './api.js';
import {
  busy, formData, formatDate, handleAuthError, initAppShell, initPasswordToggles, initPublicShell, markPremium, showFormError, toast,
} from './ui.js';
import { ACCENTS, ART_LABELS, avatarHtml, pixelSvg } from './pixel.js';
import { initHold, initSlider, initSwitch, setLoading, reveal } from './fx.js';
import { getPrefs, setPrefs } from './prefs.js';

const $ = (s) => document.querySelector(s);
const AVATAR_NAMES = { ...ART_LABELS, chat: 'Chat endormi' };
const TABS = ['profil', 'securite', 'sessions', 'preferences', 'abonnement'];
const PHOTO = '__photo';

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
  const photo = d.avatar === PHOTO;
  return {
    avatar: photo || !d.avatar ? user.profile.avatar : d.avatar,
    useImage: photo,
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
  $('#preview-avatar').innerHTML = avatarHtml({ ...p, image: user.profile.image }, 96);
  $('#preview-name').textContent = p.displayName || '…';
  $('#preview-handle').textContent = `@${p.username}`;
  $('#preview-status').textContent = `Zz ${p.status}`;
  $('#preview-bio').textContent = p.bio;
  $('#bio-count').textContent = `${p.bio.length} / 160`;
  document.querySelectorAll('#avatar-choices .choice').forEach((label) => {
    const a = label.dataset.avatar;
    label.querySelector('.choice-art').innerHTML = a === PHOTO
      ? avatarHtml({ useImage: true, image: user.profile.image }, 40)
      : pixelSvg(a, { accent: p.accent, size: 40 });
  });
  $('#photo-thumb').innerHTML = user.profile.image ? avatarHtml({ useImage: true, image: user.profile.image }, 64) : pixelSvg('pc', { accent: p.accent, size: 64 });
  $('#photo-remove').hidden = !user.profile.image;
}

const isPremium = () => user.plan?.id === 'premium';

/** Petite étiquette « Premium » sur les choix réservés, et refus poli au clic. */
function lockChoice(label, premiumOnly) {
  label.classList.toggle('is-locked', premiumOnly && !isPremium());
  label.addEventListener('click', (e) => {
    if (!label.classList.contains('is-locked')) return;
    e.preventDefault();
    toast('Réservé à Premium. Découvre les offres dans l’onglet Abonnement.');
  });
}

function buildChoices() {
  const av = $('#avatar-choices');
  const avatars = user.profile.image ? [PHOTO, ...options.avatars] : options.avatars;
  av.querySelectorAll('.choice').forEach((c) => c.remove());
  $('#accent-choices').querySelectorAll('.choice').forEach((c) => c.remove());
  for (const a of avatars) {
    const label = document.createElement('label');
    label.className = 'choice';
    label.dataset.avatar = a;
    label.dataset.tip = a === PHOTO ? 'Ma photo' : AVATAR_NAMES[a] || a;
    label.innerHTML = '<input type="radio" name="avatar"><span class="choice-art"></span><span class="visually-hidden"></span>';
    label.querySelector('input').value = a;
    label.querySelector('input').checked = a === PHOTO ? Boolean(user.profile.useImage) : !user.profile.useImage && a === user.profile.avatar;
    label.querySelector('.visually-hidden').textContent = a === PHOTO ? 'Ma photo' : AVATAR_NAMES[a] || a;
    lockChoice(label, options.premiumAvatars?.includes(a));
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
    lockChoice(label, options.premiumAccents?.includes(c));
    ac.append(label);
  }
  if (!$('#status').options.length) $('#status').replaceChildren(...options.statuses.map((s) => new Option(s, s, false, s === user.profile.status)));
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

/* ---------- Photo de profil ---------- */
const PHOTO_SIZE = 128;
const PHOTO_MAX = 58 * 1024;
let lastFile = null;

// createImageBitmap lit le fichier sans passer par une adresse blob: (interdite par la CSP du site).
async function loadImage(file) {
  try { return await createImageBitmap(file); }
  catch { throw new Error('Cette image ne peut pas être lue.'); }
}

/** Recadre au centre en carré, réduit à 128 × 128, avec l'effet pixel si demandé. */
async function processPhoto(file, pixel) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choisis une image PNG, JPEG ou WebP.');
  if (file.size > 15 * 1024 * 1024) throw new Error('Image trop lourde (15 Mo au maximum).');
  const img = await loadImage(file);
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  const out = document.createElement('canvas');
  out.width = out.height = PHOTO_SIZE;
  const g = out.getContext('2d');
  if (pixel) {
    const small = document.createElement('canvas');
    small.width = small.height = 32;
    small.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, 32, 32);
    g.imageSmoothingEnabled = false;
    g.drawImage(small, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  } else {
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, sx, sy, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  }
  img.close();
  for (const [type, q] of [['image/webp', 0.9], ['image/webp', 0.75], ['image/jpeg', 0.8], ['image/png']]) {
    const data = out.toDataURL(type, q);
    if (data.startsWith(`data:${type}`) && data.length * 0.75 < PHOTO_MAX) return data;
  }
  throw new Error('Impossible de réduire cette image assez.');
}

async function uploadPhoto(file) {
  const thumb = $('#photo-thumb');
  thumb.classList.add('is-busy');
  try {
    const image = await processPhoto(file, $('#photo-pixel').checked);
    const res = await api('/api/account/avatar-image', { method: 'PUT', body: { image } });
    user = res.user;
    afterProfileChange();
    toast('Photo de profil enregistrée.', 'ok');
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message, 'error');
  } finally {
    thumb.classList.remove('is-busy');
  }
}

/** Après un changement venu du serveur : choix, aperçu, puce de l'en-tête. */
function afterProfileChange() {
  buildChoices();
  preview();
  const chip = document.querySelector('[data-user-chip]');
  chip.querySelector('.chip-avatar').innerHTML = avatarHtml(user.profile, 26);
  chip.querySelector('.chip-name').textContent = user.profile.displayName;
}

/* ---------- Abonnement ---------- */
const OFFER_NAMES = { monthly: 'Mensuel, 5,99 € par mois', commit: 'Engagement 1 an, 3,99 € par mois', yearly: 'Annuel, 34,99 € par an' };
const dateLong = (ms) => new Date(ms).toLocaleDateString('fr-FR', { dateStyle: 'long' });

function renderPlan() {
  const plan = user.plan;
  const premium = plan.id === 'premium';
  $('#preview-premium').hidden = !premium;
  $('#plan-art').innerHTML = pixelSvg(premium ? 'couronne' : 'oreiller', { accent: user.profile.accent, size: 56 });
  $('#plan-name').textContent = premium ? 'MySleep Premium' : 'MySleep Gratuit';
  $('#plan-name').classList.toggle('gold-text', premium);
  let detail = 'Toutes les fonctions de base, 1 PC relié.';
  if (premium && plan.granted) detail = 'Premium offert par le propriétaire du site.';
  else if (premium) {
    detail = OFFER_NAMES[plan.offer] || 'Abonnement actif';
    if (plan.status === 'past_due') detail += '. Le dernier paiement a échoué : mets à jour ta carte.';
    else if (plan.cancelAt) detail += `. Résilié : Premium s'arrête le ${dateLong(plan.cancelAt)}.`;
    else if (plan.currentPeriodEnd) detail += `. Prochain renouvellement le ${dateLong(plan.currentPeriodEnd)}.`;
  }
  $('#plan-detail').textContent = detail;
  const l = plan.limits;
  const rows = [
    ['PC reliés', `${l.machines} maximum`],
    ['Résolution', `jusqu'à ${l.maxResolution}*`],
    ['Images par seconde', `jusqu'à ${l.maxFps}*`],
    ['Durée de session', l.sessionHours ? `${l.sessionHours} h*` : 'sans limite*'],
  ];
  $('#plan-limits').replaceChildren(...rows.map(([k, v]) => {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><strong></strong>';
    li.firstChild.textContent = k;
    li.lastChild.textContent = v;
    return li;
  }));
  const hasSub = premium && !plan.granted && plan.offer;
  $('#plan-upgrade').hidden = premium;
  $('#plan-portal').hidden = !hasSub;
  $('#plan-sync').hidden = premium;
  $('#plan-resume').hidden = !(hasSub && plan.cancelAt);
  $('#plan-cancel').hidden = !(hasSub && !plan.cancelAt);
  const hint = $('#plan-cancel-hint');
  hint.hidden = !(hasSub && !plan.cancelAt);
  hint.textContent = plan.commitmentEnd && Date.now() < plan.commitmentEnd
    ? `Engagement d'un an : en résiliant, Premium continue et s'arrête le ${dateLong(plan.commitmentEnd)}.`
    : 'En résiliant, Premium continue jusqu’à la fin de la période déjà payée.';
  markPremium(user);
}

async function refreshUser() {
  ({ user } = await get('/api/account/me'));
  renderPlan();
  afterProfileChange();
}

/** Retour du paiement : Stripe prévient le serveur, cela peut prendre quelques secondes. */
async function welcomeBack() {
  const sessionId = new URLSearchParams(location.search).get('session_id');
  history.replaceState(null, '', `${location.pathname}#abonnement`);
  if (isPremium()) { toast('Bienvenue dans Premium ! Merci de soutenir MySleep.', 'ok'); return; }
  toast('Paiement reçu, activation de Premium…');
  for (let i = 0; i < 8; i++) {
    // On demande directement à Stripe (ne dépend pas du webhook), puis on relit le compte.
    if (sessionId && i < 4) await post('/api/billing/sync', { sessionId }).catch(() => {});
    await refreshUser().catch(() => {});
    if (isPremium()) { toast('Bienvenue dans Premium ! Merci de soutenir MySleep.', 'ok'); return; }
    await new Promise((r) => setTimeout(r, 2500));
  }
  toast("Premium n'est pas encore actif. Recharge la page dans une minute ; si rien ne change, contacte le propriétaire du site.", 'error');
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
    li.querySelector('.meta').textContent = `Ouverte le ${formatDate(s.createdAt)}, active le ${formatDate(s.lastSeen)}, IP ${s.ip}`
      + (s.remember ? ` · reste connectée (jusqu’au ${formatDate(s.expiresAt)} au plus tard si inactive)` : ' · se ferme avec le navigateur ou après 4 h sans activité');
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
/* ---------- Alertes de connexion (e-mail à chaque session sur un de mes PC) ---------- */
function initConnectionAlerts() {
  const sw = $('#alert-connections');
  sw.setAttribute('aria-checked', String(user.alerts?.connections !== false));
  sw.addEventListener('click', async () => {
    const next = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(next));
    try {
      const res = await patch('/api/account/profile', { alertConnections: next });
      user = res.user;
      toast(next ? 'Tu recevras un e-mail à chaque connexion.' : 'Plus d’e-mail à chaque connexion.');
    } catch (err) {
      sw.setAttribute('aria-checked', String(!next));
      toast(err.message, 'error');
    }
  });
}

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
  renderPlan();
  initConnectionAlerts();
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
      afterProfileChange();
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

  // Photo de profil
  $('#photo-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) { lastFile = file; uploadPhoto(file); }
  });
  $('#photo-pixel').addEventListener('change', () => { if (lastFile) uploadPhoto(lastFile); });
  $('#photo-remove').addEventListener('click', async (e) => {
    try {
      const res = await busy(e.currentTarget, 'Suppression…', () => del('/api/account/avatar-image'));
      user = res.user;
      lastFile = null;
      afterProfileChange();
      toast('Photo supprimée : retour à ton avatar pixel.', 'ok');
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  });

  // Abonnement
  const billingCall = (path) => async (e) => {
    try {
      const res = await busy(e.currentTarget, 'Un instant…', () => post(path));
      if (res.url) { location.href = res.url; return; }
      await refreshUser();
      toast('Abonnement mis à jour.', 'ok');
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  };
  $('#plan-portal').addEventListener('click', billingCall('/api/billing/portal'));
  $('#plan-sync').addEventListener('click', async (e) => {
    try {
      const res = await busy(e.currentTarget, 'Vérification auprès de Stripe…', () => post('/api/billing/sync'));
      await refreshUser();
      if (isPremium()) toast('Paiement retrouvé : Premium est actif !', 'ok');
      else if (res.found) toast(`Abonnement trouvé mais pas actif (état Stripe : ${res.plan.status}).`, 'error');
      else toast('Aucun abonnement payé avec ce compte n’a été trouvé chez Stripe.', 'error');
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  });
  $('#plan-resume').addEventListener('click', billingCall('/api/billing/resume'));
  initHold($('#plan-cancel'), async () => {
    try {
      await post('/api/billing/cancel');
      await refreshUser();
      toast('Abonnement résilié. Premium reste actif jusqu’à la date indiquée.', 'ok');
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  }, 1400);
  if (new URLSearchParams(location.search).get('premium') === 'merci') welcomeBack();

  // Coucher toutes les sessions : il faut maintenir le bouton
  initHold($('#revoke-all'), async () => {
    await post('/api/account/sessions/revoke-all').catch(() => {});
    location.href = '/login.html?bye=1';
  }, 1400);
}

main();
