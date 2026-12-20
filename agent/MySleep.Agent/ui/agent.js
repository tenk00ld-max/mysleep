// Fenêtre de l'agent : affiche l'état envoyé par l'agent (C#) et lui renvoie des commandes d'une liste fermée.
// Pont : window.chrome.webview (WebView2). Aucune donnée ne part ailleurs que vers l'agent local.
'use strict';

const $ = (s) => document.querySelector(s);
const bridge = window.chrome?.webview;
const send = (cmd, extra = {}) => bridge?.postMessage({ cmd, ...extra });

/* ---------- Lune en pixels (même dessin que l'icône de l'agent et le site) ---------- */
const MOON = [
  '....####....',
  '..#####.....',
  '.####+......',
  '.###+.......',
  '####+.......',
  '####+.......',
  '####+.......',
  '####+.......',
  '.###+.......',
  '.####+......',
  '..#####.....',
  '....####....',
];
function moonSvg(size) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  MOON.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === '.') return;
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', 1); r.setAttribute('height', 1);
    r.setAttribute('fill', c === '#' ? '#f2e7a6' : '#c9b86a');
    svg.append(r);
  }));
  return svg;
}
document.querySelectorAll('[data-moon]').forEach((el) => el.append(moonSvg(Number(el.dataset.moon))));

/* ---------- Onglets : l'avant part en premier, l'arrière rattrape ---------- */
const tabs = $('#tabs');
const indicator = document.createElement('span');
indicator.className = 'slide-indicator';
tabs.prepend(indicator);
let prevLeft = null;
function moveIndicator(tab, instant = false) {
  const l = tab.offsetLeft;
  const r = tabs.clientWidth - (tab.offsetLeft + tab.offsetWidth);
  if (instant || prevLeft === null) {
    indicator.style.transition = 'none';
    requestAnimationFrame(() => requestAnimationFrame(() => { indicator.style.transition = ''; }));
  } else {
    indicator.dataset.dir = l > prevLeft ? 'right' : 'left';
  }
  indicator.style.setProperty('--l', `${l}px`);
  indicator.style.setProperty('--r', `${r}px`);
  prevLeft = l;
}
function selectTab(name) {
  tabs.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    if (on) moveIndicator(t);
  });
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
}
tabs.addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (t) selectTab(t.dataset.tab);
});
tabs.addEventListener('pointerover', (e) => {
  const t = e.target.closest('.tab');
  if (t) moveIndicator(t);
});
tabs.addEventListener('pointerleave', () => moveIndicator(tabs.querySelector('[aria-selected="true"]')));
addEventListener('resize', () => moveIndicator(tabs.querySelector('[aria-selected="true"]'), true));

/* ---------- Message ---------- */
let toastTimer = 0;
function toast(text, kind = 'ok') {
  const t = $('#toast');
  t.textContent = text;
  t.dataset.kind = kind;
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth;
  t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
}

/* ---------- Code de liaison en 8 cases ---------- */
const codeInput = $('#code');
const cells = $('.code-cells');
for (let i = 0; i < 8; i++) {
  if (i === 4) { const d = document.createElement('span'); d.className = 'cell-dash'; cells.append(d); }
  const c = document.createElement('span');
  c.className = 'cell';
  cells.append(c);
}
const cleanCode = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
function renderCode() {
  const v = cleanCode(codeInput.value);
  const focused = document.activeElement === codeInput;
  cells.querySelectorAll('.cell').forEach((c, i) => {
    c.textContent = v[i] || '';
    c.classList.toggle('is-filled', Boolean(v[i]));
    c.classList.toggle('is-caret', focused && i === Math.min(v.length, 7) && v.length < 8);
  });
}
codeInput.addEventListener('input', () => {
  const v = cleanCode(codeInput.value);
  codeInput.value = v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
  $('#pair-error').hidden = true;
  renderCode();
});
codeInput.addEventListener('focus', renderCode);
codeInput.addEventListener('blur', renderCode);
$('#code-boxes').addEventListener('click', () => codeInput.focus());
renderCode();

$('#pair-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = cleanCode(codeInput.value);
  if (code.length !== 8) { pairError('Le code fait 8 caractères, par exemple ABCD-2345.'); return; }
  const btn = $('#pair-submit');
  btn.disabled = true;
  btn.firstElementChild.textContent = 'Liaison…';
  send('pair', { code, name: $('#name').value.trim(), server: $('#server').value.trim() });
});
function pairError(text) {
  const box = $('#code-boxes');
  $('#pair-error').textContent = text;
  $('#pair-error').hidden = false;
  box.classList.remove('is-shake');
  void box.offsetWidth;
  box.classList.add('is-shake');
}

/* ---------- Commandes ---------- */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (!b || b.dataset.cmd === 'kick') return;
  send(b.dataset.cmd);
});
$('#perm-mouse').addEventListener('change', (e) => send('perm', { mouse: e.target.checked }));
$('#perm-keyboard').addEventListener('change', (e) => send('perm', { keyboard: e.target.checked }));
$('#set-accept').addEventListener('change', (e) => send('set-accept', { value: e.target.checked }));
$('#set-autostart').addEventListener('change', (e) => send('set-autostart', { value: e.target.checked }));
$('#set-service').addEventListener('change', (e) => send('set-service', { value: e.target.checked }));

// Expulser : maintenir 1 seconde (évite un clic accidentel)
const kick = $('#kick');
let holdTimer = 0;
const holdStart = (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  kick.classList.add('is-holding');
  holdTimer = setTimeout(() => { kick.classList.remove('is-holding'); send('kick'); }, 1000);
};
const holdEnd = () => { clearTimeout(holdTimer); kick.classList.remove('is-holding'); };
kick.addEventListener('pointerdown', holdStart);
kick.addEventListener('pointerup', holdEnd);
kick.addEventListener('pointerleave', holdEnd);
kick.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); holdStart(e); } });
kick.addEventListener('keyup', holdEnd);

/* ---------- Affichage de l'état ---------- */
let state = null;
let sessionTimer = 0;
const initial = (s) => (s || '?').trim().charAt(0).toUpperCase() || '?';
const hostOf = (url) => { try { return new URL(url).host; } catch { return url || ''; } };
const duration = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m}:${sec}`;
};

function render(s) {
  const wasPaired = state?.paired;
  state = s;
  $('#version').textContent = `Agent ${s.version}`;
  $('#view-pair').hidden = s.paired;
  $('#view-main').hidden = !s.paired;

  if (!s.paired) {
    if (!$('#server').value) $('#server').value = s.server || 'https://';
    if (!$('#name').value) $('#name').value = s.machineName || '';
    if (wasPaired !== false) setTimeout(() => codeInput.focus(), 50);
    return;
  }
  if (!wasPaired) requestAnimationFrame(() => selectTab(s.session ? 'session' : 'pc'));

  // Ce PC
  $('#status-text').textContent = s.statusText;
  $('#status-text').dataset.level = s.statusLevel;
  $('#ring').dataset.level = s.statusLevel;
  $('#status-sub').textContent = s.live ? 'Connexion temps réel avec le site' : s.statusLevel === 'ok' ? 'Battement de cœur toutes les 30 s' : '';
  $('#account').textContent = s.account || '—';
  $('#avatar').textContent = initial(s.account);
  $('#server-name').textContent = hostOf(s.server);
  $('#machine').textContent = s.machineName || '—';
  $('#machine-sub').textContent = s.os || 'Windows';
  $('#about').textContent = `MySleep Agent ${s.version} · ${hostOf(s.server)}`;

  // Session
  const live = s.session;
  $('#session-empty').hidden = Boolean(live);
  $('#session-live').hidden = !live;
  $('#tab-dot').hidden = !live;
  $('#session-empty-sub').textContent = s.accept
    ? "Quand quelqu'un ouvre ce PC depuis le site, tu le verras ici et tu pourras tout couper."
    : 'Les connexions à distance sont désactivées (onglet Réglages).';
  const blocked = s.blockedUntil && s.blockedUntil > Date.now();
  $('#blocked').hidden = !blocked || Boolean(live);
  if (blocked) $('#blocked-text').textContent = `Nouvelles connexions bloquées jusqu'à ${new Date(s.blockedUntil).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`;
  clearInterval(sessionTimer);
  if (live) {
    $('#viewer').textContent = live.viewer;
    $('#viewer-avatar').textContent = initial(live.viewer);
    $('#perm-mouse').checked = live.mouse;
    $('#perm-keyboard').checked = live.keyboard;
    $('[data-state="mouse"]').textContent = live.mouse ? 'Autorisée' : 'Coupée : elle ne peut que regarder';
    $('[data-state="keyboard"]').textContent = live.keyboard ? 'Autorisé' : 'Coupé';
    const tick = () => { $('#since').textContent = duration(Date.now() - live.since); };
    tick();
    sessionTimer = setInterval(tick, 1000);
  }

  // Mise à jour
  const up = s.update;
  $('#update').hidden = !up;
  if (up) {
    const working = /^(Téléchargement|Installation)/.test(up.status || '');
    $('#update-title').textContent = `Version ${up.version} disponible`;
    $('#update-sub').textContent = up.status || (up.auto
      ? 'Elle s\'installera toute seule dès que personne n\'est connecté.'
      : 'Un clic, Windows demande ton accord, puis tout se fait seul.');
    $('#update-btn').hidden = up.auto;
    $('#update-btn').disabled = working;
    $('#update-btn').textContent = working ? 'En cours…' : 'Installer';
  }
  $('#updates-mode').textContent = s.autoUpdates
    ? 'Mises à jour : automatiques (service MySleep).'
    : 'Mises à jour : MySleep te prévient quand une nouvelle version sort.';

  // Réglages
  $('#set-accept').checked = s.accept;
  $('#set-autostart').checked = s.autostart;
  $('#row-service').hidden = !s.serviceInstalled;
  $('#set-service').checked = s.serviceActive;
}

function onHostMessage(m) {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'state') {
    const hadSession = Boolean(state?.session);
    render(m.state);
    if (!hadSession && m.state.session && m.state.paired) selectTab('session');
  } else if (m.type === 'pair-result') {
    const btn = $('#pair-submit');
    btn.disabled = false;
    btn.firstElementChild.textContent = 'Relier ce PC';
    if (m.error) pairError(m.error);
    else toast('Ce PC est relié à ton compte.');
  } else if (m.type === 'toast') {
    toast(m.text, m.kind);
  }
}
bridge?.addEventListener('message', (e) => onHostMessage(e.data));
send('ready');
