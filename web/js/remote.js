// Bureau à distance dans le navigateur (phases 5 à 7 et 9).
//
// 1. On demande une session au serveur (canal temps réel /api/live). Le serveur vérifie
//    que le PC est à nous, qu'il est joignable, et applique les limites de l'offre.
// 2. Le PC envoie une offre WebRTC ; on répond. Ensuite l'image (VP8), le son (Opus)
//    et la souris / le clavier passent directement entre le PC et ce navigateur,
//    chiffrés de bout en bout (DTLS-SRTP). Le serveur ne voit pas l'écran.
// 3. Tout ce qui est affiché dans « Mesures » est mesuré, rien n'est estimé.
import { get } from './api.js';
import { hydrateArt } from './pixel.js';
import { initTips, initSlider } from './fx.js';
import { toast } from './ui.js';

const $ = (s) => document.querySelector(s);
const video = $('#screen');
const machineId = new URLSearchParams(location.search).get('pc');

const REASONS = {
  'arrêtée': 'Tu as fermé la session.',
  'durée-max': "Durée maximale atteinte (2 h avec l'offre Gratuite). Reconnecte-toi pour continuer, ou passe à Premium.",
  'remplacée': 'Une autre fenêtre s’est connectée à ce PC.',
  'pc-déconnecté': "Le PC s'est déconnecté (veille, arrêt, ou plus d'Internet).",
  'navigateur-fermé': 'Fenêtre fermée.',
  'connexion-impossible': "Impossible d'établir la liaison directe avec le PC. Le réseau bloque peut-être la connexion (Wi-Fi d'école, 4G…). Premium utilise un relais pour ces cas.",
  'capture-impossible': "Le PC n'a pas pu capturer son écran (écran verrouillé par Windows sans le service MySleep, ou écran éteint).",
  'refusée-sur-le-pc': 'Les connexions sont désactivées dans le menu de l’agent sur le PC.',
  'canal-coupé': 'Le PC a perdu sa connexion avec MySleep.',
  'erreur-agent': "L'agent du PC s'est arrêté pendant la session. Son journal est sur le PC : dossier %LOCALAPPDATA%\\MySleep\\logs (ou C:\\ProgramData\\MySleep\\logs s'il tourne en service), fichier agent-AAAAMMJJ.log.",
  'non-disponible': "L'agent de ce PC est trop ancien pour le bureau à distance. Mets-le à jour.",
  'fermée': 'Connexion fermée.',
  'coupée-sur-le-pc': 'La personne devant le PC a mis fin à la session.',
  'pc-oublié': "Ce PC a été retiré du compte (délié depuis le PC ou oublié depuis le site). Il faut le relier à nouveau pour s'y connecter.",
  'expulsée': 'La personne devant le PC t’a déconnecté. Tu pourras te reconnecter dans quelques minutes.',
  'partage-requis': "Le téléphone doit d'abord autoriser le partage d'écran : ouvre l'app MySleep sur le téléphone, appuie sur « Autoriser » (Android le redemande après chaque redémarrage), puis réessaie.",
};

// Fins « accidentelles » : on se reconnecte tout seul. Les autres (expulsé, PC oublié, durée…) jamais.
const TRANSIENT = new Set(['pc-déconnecté', 'canal-coupé', 'erreur-agent', 'fermée', 'navigateur-fermé', 'connexion-impossible']);

let live = null;
let offlineRetries = 0;
let pc = null;
let channel = null;
let fast = null; // canal sans renvoi : souris + mesure du délai
let sessionId = null;
let limits = null;
let endsAt = null;
let relayAllowed = false;
let ended = false;
let gotFirstFrame = false;

/* ---------- Écran d'attente / erreurs ---------- */
function overlay(title, text, { retry = false } = {}) {
  $('#overlay').hidden = false;
  $('#overlay-title').textContent = title;
  $('#overlay-text').textContent = text;
  $('#retry').hidden = !retry;
}
const hideOverlay = () => { $('#overlay').hidden = true; };

/* ---------- Signalisation ---------- */
function send(msg) { if (live?.readyState === WebSocket.OPEN) live.send(JSON.stringify(msg)); }

function openLive() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`);
    ws.addEventListener('open', () => { live = ws; resolve(ws); });
    ws.addEventListener('error', () => reject(new Error('Le serveur MySleep ne répond pas.')));
    ws.addEventListener('message', (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      onSignal(msg).catch((err) => console.error(err));
    });
    ws.addEventListener('close', (e) => {
      if (live !== ws) return; // ancienne connexion déjà remplacée
      live = null;
      if (e.code === 4401) { location.href = '/login.html'; return; }
      if (ended || !sessionId) return;
      // L'image passe en direct avec le PC : on garde la session et on rouvre le lien avec le serveur.
      if (gotFirstFrame && pc?.connectionState === 'connected') resumeLive();
      else finish('Le lien avec le serveur MySleep est coupé.', true, { auto: true });
    });
  });
}

/* Coupure du lien avec le serveur pendant une session : nouvelles tentatives pendant ~18 s,
   puis on reprend la même session (le serveur la garde 20 s). La vidéo continue pendant ce temps. */
async function resumeLive() {
  toast('Lien avec le serveur coupé, reconnexion… (l’image continue)', 'error');
  for (let i = 0; i < 9 && !ended; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 500 : 2000));
    try {
      await openLive();
      send({ type: 'session-resume', sessionId });
      return;
    } catch { /* on réessaie */ }
  }
  finish('Le lien avec le serveur MySleep est coupé.', true, { auto: true });
}

/* Reconnexion automatique : au plus 3 fois en 3 minutes, pour ne jamais boucler sans fin. */
const AUTO_KEY = 'ms-auto-reconnect';
function autoReconnectAllowed() {
  const now = Date.now();
  let tries = [];
  try { tries = JSON.parse(sessionStorage.getItem(AUTO_KEY) || '[]').filter((t) => now - t < 180_000); } catch { tries = []; }
  if (tries.length >= 3) return false;
  tries.push(now);
  sessionStorage.setItem(AUTO_KEY, JSON.stringify(tries));
  return true;
}

function justAutoReconnected() {
  try { return JSON.parse(sessionStorage.getItem(AUTO_KEY) || '[]').some((t) => Date.now() - t < 60_000); } catch { return false; }
}

async function onSignal(msg) {
  if (msg.type === 'machines') {
    const m = msg.machines.find((x) => x.id === machineId);
    if (m) { $('#pc-name').textContent = m.name; document.title = `${m.name}, MySleep`; }
    return;
  }
  if (msg.type === 'session-error' && !sessionId) {
    // PC pas (encore) joignable, par ex. son agent se reconnecte après une coupure : on réessaie 30 s.
    if (msg.code === 'offline' && justAutoReconnected() && offlineRetries++ < 10) {
      overlay('Connexion en cours…', 'Le PC se reconnecte à MySleep…');
      setTimeout(() => send({ type: 'session-start', machineId, profile: $('#quality').value }), 3000);
      return;
    }
    finish(msg.error, msg.code !== 'locked');
    return;
  }
  if (msg.type === 'session-ready' && !sessionId) {
    sessionId = msg.sessionId;
    limits = msg.limits;
    endsAt = msg.endsAt;
    relayAllowed = msg.relay;
    applyPlatform(msg.platform);
    applyLimits();
    createPeer(msg.iceServers);
    overlay('Connexion en cours…', 'Ton PC prépare son écran.');
    return;
  }
  if (msg.sessionId !== sessionId) return;
  if (msg.type === 'rtc-offer') {
    await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    send({ type: 'rtc-answer', sessionId, sdp: pc.localDescription.sdp });
    overlay('Connexion en cours…', 'Liaison chiffrée avec le PC…');
  } else if (msg.type === 'rtc-ice' && msg.candidate?.candidate) {
    try { await pc.addIceCandidate(msg.candidate); } catch (err) { console.warn('ICE', err); }
  } else if (msg.type === 'session-resumed') {
    toast('Reconnecté.', 'ok');
  } else if (msg.type === 'session-ended') {
    finish(REASONS[msg.reason] || `Session terminée (${msg.reason}).`, !['arrêtée', 'pc-oublié'].includes(msg.reason),
      { auto: TRANSIENT.has(msg.reason) });
  }
}

function createPeer(iceServers) {
  pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  pc.addEventListener('icecandidate', (e) => {
    if (e.candidate) send({ type: 'rtc-ice', sessionId, candidate: e.candidate.toJSON() });
  });
  pc.addEventListener('track', (e) => {
    // Latence minimale : pas de tampon de lecture supplémentaire (phase 9).
    try { e.receiver.jitterBufferTarget = 0; } catch { /* navigateur ancien */ }
    try { e.receiver.playoutDelayHint = 0; } catch { /* idem */ }
    if (!video.srcObject) video.srcObject = new MediaStream();
    video.srcObject.addTrack(e.track);
    video.play().catch(() => {});
    if (e.track.kind === 'video') watchDecoding();
  });
  pc.addEventListener('datachannel', (e) => {
    if (e.channel.label === 'mysleep-fast') {
      fast = e.channel;
      fast.addEventListener('message', onChannelMessage);
      fast.addEventListener('open', startPing);
      return;
    }
    channel = e.channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 256 * 1024;
    channel.addEventListener('message', onChannelMessage);
    channel.addEventListener('open', () => {
      sendCtl({ t: 'q', p: $('#quality').value });
    });
  });
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed') finish(REASONS['connexion-impossible'], true, { auto: gotFirstFrame });
  });
}

video.addEventListener('loadeddata', () => {
  // ended : une image vide arrive parfois après la fermeture, elle ne doit pas cacher « Session terminée ».
  if (gotFirstFrame || ended) return;
  gotFirstFrame = true;
  hideOverlay();
  video.focus();
  startStatsLoop();
  // On montre la barre quelques secondes pour qu'on la découvre, puis elle se replie en pastille.
  openBar();
  setTimeout(() => closeBar(), 4000);
});

function finish(text, retry = false, { auto = false } = {}) {
  if (ended) return;
  ended = true;
  // Session qui marchait et coupure accidentelle : on relance tout seul, sans avoir à rafraîchir.
  if (auto && retry && gotFirstFrame && autoReconnectAllowed()) {
    setTimeout(() => location.reload(), 1500);
    text = `${text} Reconnexion automatique…`;
    retry = false;
  }
  stopStatsLoop();
  releaseAll();
  exitGameMode();
  if (sessionId) send({ type: 'session-stop', sessionId });
  try { pc?.close(); } catch { /* rien */ }
  overlay('Session terminée', text, { retry });
  $('#timer').hidden = true;
}

/* ---------- Canal de contrôle (souris, clavier, réglages) ---------- */
function sendCtl(obj) {
  if (channel?.readyState === 'open') channel.send(JSON.stringify(obj));
}
// Mouvements de souris : canal rapide (un paquet perdu ne retient pas les suivants), sinon canal normal.
function sendFast(obj) {
  if (fast?.readyState === 'open') fast.send(JSON.stringify(obj));
  else sendCtl(obj);
}

/* Délai réel mesuré par ping sur le canal rapide : il passe par la même file d'attente que la vidéo,
   donc il monte dès que la box sature (bien avant les pertes). Le PC s'en sert pour régler son débit. */
const pings = new Map();
let pingId = 0;
let pingTimer = 0;
const rttSamples = [];
function startPing() {
  clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    if (fast?.readyState !== 'open') return;
    pingId = (pingId + 1) % 1e6;
    pings.set(pingId, performance.now());
    if (pings.size > 20) pings.delete(pings.keys().next().value);
    fast.send(JSON.stringify({ t: 'ping', id: pingId }));
  }, 250);
}
function measuredRtt() {
  if (!rttSamples.length) return null;
  const s = [...rttSamples].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]);
}

function onChannelMessage(e) {
  if (typeof e.data !== 'string') return;
  let m;
  try { m = JSON.parse(e.data); } catch { return; }
  if (m.t === 'pong') {
    const t0 = pings.get(m.id);
    if (t0 != null) {
      pings.delete(m.id);
      rttSamples.push(performance.now() - t0);
      if (rttSamples.length > 4) rttSamples.shift();
    }
    return;
  }
  if (m.t === 'stats') agentStats = m;
  else if (m.t === 'perm') onPermissions(m);
  else if (m.t === 'input-warn') {
    // Le PC dit que Windows bloque la souris / le clavier (mesuré sur le PC, pas supposé).
    if (m.text) toast(`Le PC ne peut pas appliquer ta souris et ton clavier : ${m.text}`, 'error');
    else toast('Souris et clavier de nouveau acceptés par le PC.', 'ok');
  }
  else if (m.t === 'clip') {
    navigator.clipboard.writeText(m.text || '')
      .then(() => toast(m.text ? 'Presse-papiers du PC copié ici.' : 'Le presse-papiers du PC est vide (ou ne contient pas de texte).', 'ok'))
      .catch(() => toast('Ton navigateur a refusé l’accès au presse-papiers.', 'error'));
  } else if (m.t === 'cad') {
    toast(m.ok ? 'Ctrl + Alt + Suppr envoyé.' : "Ctrl + Alt + Suppr demande le service MySleep (installateur, option « écran de connexion »).", m.ok ? 'ok' : 'error');
  } else if (m.t === 'file-saved') {
    fileDone(m);
  }
}

/* ---------- Autorisations données par la personne devant le PC ---------- */
const perm = { mouse: true, keyboard: true };
function onPermissions(m) {
  const changes = [];
  if (m.mouse !== perm.mouse) changes.push(m.mouse ? 'Souris rendue' : 'Souris coupée');
  if (m.keyboard !== perm.keyboard) changes.push(m.keyboard ? 'clavier rendu' : 'clavier coupé');
  perm.mouse = m.mouse !== false;
  perm.keyboard = m.keyboard !== false;
  document.body.classList.toggle('no-mouse', !perm.mouse);
  document.body.classList.toggle('no-keyboard', !perm.keyboard);
  const badge = $('#perm-badge');
  if (badge) {
    const off = [!perm.mouse && 'souris', !perm.keyboard && 'clavier'].filter(Boolean);
    badge.hidden = off.length === 0;
    badge.textContent = off.length === 2 ? 'Souris et clavier coupés par le PC'
      : !perm.mouse ? 'Souris coupée par le PC' : !perm.keyboard ? 'Clavier coupé par le PC' : '';
  }
  if (changes.length) {
    const txt = changes.join(', ');
    toast(`${txt[0].toUpperCase()}${txt.slice(1)} par la personne devant le PC.`, perm.mouse && perm.keyboard ? 'ok' : 'error');
  }
}

/* ---------- Souris ---------- */
// Coordonnées relatives à l'image réellement affichée (la vidéo garde ses proportions).
function videoRect() {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale;
  const h = vh * scale;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
}

let lastMove = 0;
let pendingMove = null;
function queueMove(msg) {
  pendingMove = msg;
  const now = performance.now();
  if (now - lastMove >= 4) flushMove(); // ~250 positions/s max
  else requestAnimationFrame(flushMove);
}
let moveSeq = 0;
function flushMove() {
  if (!pendingMove) return;
  if (pendingMove.t === 'mm') pendingMove.n = moveSeq = (moveSeq + 1) % 1e9;
  sendFast(pendingMove);
  pendingMove = null;
  lastMove = performance.now();
}

let relX = 0;
let relY = 0;
video.addEventListener('pointermove', (e) => {
  if (!gotFirstFrame) return;
  if (document.pointerLockElement === video) {
    // Mode jeu : on envoie des déplacements relatifs, cumulés jusqu'à l'envoi.
    relX += e.movementX;
    relY += e.movementY;
    if (relX || relY) { queueMove({ t: 'mr', dx: Math.round(relX), dy: Math.round(relY) }); relX = 0; relY = 0; }
    return;
  }
  const r = videoRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  if (x < 0 || y < 0 || x > 1 || y > 1) return;
  queueMove({ t: 'mm', x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 });
});

const pressedButtons = new Set();
video.addEventListener('pointerdown', (e) => {
  if (!gotFirstFrame) return;
  e.preventDefault();
  video.focus();
  enableSound(); // premier clic = geste de l'utilisateur : le son peut démarrer
  if (gameMode && document.pointerLockElement !== video) video.requestPointerLock?.();
  pendingMove = null;
  if (document.pointerLockElement !== video) {
    const r = videoRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    moveSeq = (moveSeq + 1) % 1e9;
    sendCtl({ t: 'mm', x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, n: moveSeq });
  } else flushMove();
  pressedButtons.add(e.button);
  sendCtl({ t: 'md', b: e.button });
});
addEventListener('pointerup', (e) => {
  if (!pressedButtons.has(e.button)) return;
  pressedButtons.delete(e.button);
  flushMove();
  sendCtl({ t: 'mu', b: e.button });
});
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  if (!gotFirstFrame) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  sendCtl({ t: 'wh', dx: Math.round(e.deltaX * unit), dy: Math.round(-e.deltaY * unit) });
}, { passive: false });

/* ---------- Clavier ---------- */
// On envoie le « code » physique de la touche (KeyA, ShiftLeft…) : la disposition
// AZERTY/QWERTY du PC s'applique donc normalement, comme sur un vrai clavier branché.
const pressedKeys = new Set();
let keyChain = Promise.resolve();

function keyAllowed(e) {
  if (!gotFirstFrame || ended) return false;
  if (document.activeElement !== video && !document.fullscreenElement) return false;
  // Touches tapées dans la barre ou le panneau « Plus » : elles servent à la page, pas au PC.
  if (document.activeElement?.closest?.('#bar, #more')) return false;
  return Boolean(e.code);
}

addEventListener('keydown', (e) => {
  if (!keyAllowed(e)) return;
  e.preventDefault();
  if (e.repeat && pressedKeys.has(e.code)) { keyChain = keyChain.then(() => sendCtl({ t: 'kd', c: e.code, k: e.key })); return; }
  pressedKeys.add(e.code);
  // Ctrl + V : on envoie d'abord ton presse-papiers au PC pour que le collage marche « naturellement ».
  if (e.code === 'KeyV' && (e.ctrlKey || e.metaKey) && autoClip) {
    keyChain = keyChain.then(() => pushClipboard(true)).catch(() => {});
  }
  // k : le caractère tapé (sert au téléphone, qui écrit du texte plutôt que des touches physiques).
  keyChain = keyChain.then(() => sendCtl({ t: 'kd', c: e.code, k: e.key }));
}, true);
addEventListener('keyup', (e) => {
  if (!pressedKeys.has(e.code)) return;
  e.preventDefault();
  pressedKeys.delete(e.code);
  keyChain = keyChain.then(() => sendCtl({ t: 'ku', c: e.code }));
}, true);

function releaseAll() {
  pressedKeys.clear();
  pressedButtons.clear();
  sendCtl({ t: 'rel' });
}
// Fenêtre quittée (Alt + Tab, autre onglet) : on relâche tout, sinon une touche resterait enfoncée sur le PC.
addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });

/* ---------- Presse-papiers ---------- */
let autoClip = true;
async function pushClipboard(silent = false) {
  try {
    const text = await navigator.clipboard.readText();
    if (text.length > 100_000) { toast('Texte trop long (100 000 caractères maximum).', 'error'); return; }
    sendCtl({ t: 'clip-set', text });
    if (!silent) toast('Presse-papiers envoyé au PC : fais Ctrl + V là-bas.', 'ok');
  } catch {
    if (silent) autoClip = false; // refusé une fois : on n'insiste pas à chaque Ctrl + V
    else toast('Ton navigateur a refusé l’accès au presse-papiers. Autorise-le dans l’icône du cadenas.', 'error');
  }
}
$('#btn-clip-send').addEventListener('click', () => pushClipboard(false));
$('#btn-clip-get').addEventListener('click', () => sendCtl({ t: 'clip-get' }));
$('#btn-cad').addEventListener('click', () => sendCtl({ t: 'cad' }));

/* ---------- Son ---------- */
function enableSound() {
  if (!video.muted) return;
  video.muted = false;
  video.play().catch(() => { video.muted = true; });
  showSound();
}
function showSound() {
  $('#btn-sound').setAttribute('aria-pressed', String(!video.muted));
  $('#sound-label').textContent = video.muted ? 'Son coupé' : 'Son activé';
  $('#btn-sound').dataset.tip = video.muted ? 'Entendre le son du PC' : 'Couper le son';
}
video.addEventListener('volumechange', showSound);
$('#btn-sound').addEventListener('click', () => {
  if (video.muted) enableSound();
  else { video.muted = true; showSound(); }
});

/* ---------- Plein écran et mode jeu ---------- */
let gameMode = false;
async function enterFullscreen() {
  if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
$('#btn-full').addEventListener('click', async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await enterFullscreen();
  video.focus();
});
async function enterGameMode() {
  gameMode = true;
  $('#btn-game').setAttribute('aria-pressed', 'true');
  await enterFullscreen();
  // Capture aussi Échap, Alt + Tab, la touche Windows… (Chrome, en plein écran uniquement).
  try { await navigator.keyboard?.lock(); } catch { /* non pris en charge */ }
  try { await video.requestPointerLock({ unadjustedMovement: true }); } catch { video.requestPointerLock?.(); }
  video.focus();
  toast('Mode jeu : maintiens Échap pour sortir.', 'info');
}
function exitGameMode() {
  if (!gameMode) return;
  gameMode = false;
  $('#btn-game').setAttribute('aria-pressed', 'false');
  try { navigator.keyboard?.unlock(); } catch { /* rien */ }
  if (document.pointerLockElement) document.exitPointerLock();
}
$('#btn-game').addEventListener('click', () => (gameMode ? exitGameMode() : enterGameMode()));
document.addEventListener('fullscreenchange', () => {
  $('#full-label').textContent = document.fullscreenElement ? 'Fenêtre' : 'Plein écran';
  $('#btn-full').dataset.tip = document.fullscreenElement ? 'Revenir en fenêtre' : 'Remplir tout l’écran';
  if (!document.fullscreenElement) exitGameMode();
  releaseAll();
});

/* ---------- Île du haut ----------
   Repliée : une pastille (lune, nom du PC, pastille réseau). Un clic (ou un toucher) l'ouvre ;
   elle se replie quand la souris la quitte, sauf si le panneau « Plus » est ouvert. */
const bar = $('#bar');
const more = $('#more');
let closeTimer = 0;
function openBar() {
  clearTimeout(closeTimer);
  bar.classList.remove('is-collapsed');
  $('#bar-handle').setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => toolsSlider?.refresh());
}
// force : fermer quoi qu'il arrive. Sinon on garde l'île ouverte si la souris est dessus,
// si le panneau « Plus » est ouvert, ou si on y navigue au clavier (focus visible).
function closeBar(force = false) {
  clearTimeout(closeTimer);
  if (!force && (!more.hidden || bar.matches(':hover') || bar.querySelector(':focus-visible'))) return;
  setMore(false);
  bar.classList.add('is-collapsed');
  $('#bar-handle').setAttribute('aria-expanded', 'false');
  // Les touches repartent vers le PC.
  if (bar.contains(document.activeElement) && gotFirstFrame && !ended) video.focus({ preventScroll: true });
}
function setMore(open) {
  if (open === !more.hidden) return;
  $('#btn-more').setAttribute('aria-expanded', String(open));
  $('#btn-more').setAttribute('aria-pressed', String(open));
  if (open) {
    more.style.top = `${Math.round(bar.getBoundingClientRect().bottom + 8)}px`;
    more.hidden = false;
    renderQuality();
    requestAnimationFrame(() => more.classList.add('is-open'));
  } else {
    more.classList.remove('is-open');
    setTimeout(() => { if (!more.classList.contains('is-open')) more.hidden = true; }, 220);
  }
}
$('#bar-handle').addEventListener('click', () => {
  if (bar.classList.contains('is-collapsed')) openBar(); else closeBar(true);
});
// Pas d'ouverture au survol : l'île s'élargit des deux côtés et déplacerait les boutons sous la souris.
bar.addEventListener('pointerenter', () => clearTimeout(closeTimer));
bar.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') closeTimer = setTimeout(() => closeBar(), 1200);
});
more.addEventListener('pointerenter', () => clearTimeout(closeTimer));
more.addEventListener('pointerleave', () => { closeTimer = setTimeout(() => { setMore(false); closeBar(); }, 1200); });
$('#btn-more').addEventListener('click', () => setMore(more.hidden));
more.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); setMore(false); $('#btn-more').focus(); }
});
// Cliquer sur l'écran referme tout : on revient au PC.
video.addEventListener('pointerdown', () => { setMore(false); closeBar(true); });
const toolsSlider = initSlider($('#bar-tools'), ':scope > .remote-btn', () => false);

/* Qualité : boutons segmentés (l'indicateur glisse, l'avant part, l'arrière suit),
   reliés à la liste #quality qui reste la référence (limites de l'offre comprises). */
let qualitySlider = null;
function renderQuality() {
  const sel = $('#quality');
  const seg = $('#quality-seg');
  if (!seg.children.length || seg.dataset.sig !== [...sel.options].map((o) => o.text + o.disabled).join('|')) {
    seg.dataset.sig = [...sel.options].map((o) => o.text + o.disabled).join('|');
    seg.querySelectorAll('.remote-seg-btn').forEach((b) => b.remove());
    for (const opt of sel.options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'remote-seg-btn';
      b.setAttribute('role', 'radio');
      b.dataset.q = opt.value;
      b.textContent = opt.text.split(' · ')[0];
      b.disabled = opt.disabled;
      if (opt.disabled) b.dataset.tip = 'Réservé à Premium';
      b.addEventListener('click', () => {
        if (sel.value === opt.value) return;
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change'));
      });
      seg.append(b);
    }
    qualitySlider ??= initSlider(seg, '.remote-seg-btn', (b) => b.getAttribute('aria-checked') === 'true');
  }
  for (const b of seg.querySelectorAll('.remote-seg-btn')) b.setAttribute('aria-checked', String(b.dataset.q === sel.value));
  const cur = sel.selectedOptions[0];
  $('#quality-hint').textContent = cur ? cur.text.split(' · ').slice(1).join(' · ') : '';
  qualitySlider?.refresh();
}
$('#btn-stop').addEventListener('click', () => {
  finish(REASONS['arrêtée']);
});
$('#retry').addEventListener('click', () => location.reload());
$('#quality').addEventListener('change', () => {
  localStorage.setItem('ms-quality', $('#quality').value);
  sendCtl({ t: 'q', p: $('#quality').value });
  renderQuality();
});

/* ---------- Téléphone Android : pas de son, de Ctrl+Alt+Suppr ni de fichiers ; boutons Retour / Accueil ---------- */
let hostPlatform = 'windows';
function applyPlatform(platform) {
  hostPlatform = platform === 'android' ? 'android' : 'windows';
  const phone = hostPlatform === 'android';
  document.body.classList.toggle('host-android', phone);
  if (!phone) return;
  Object.assign(REASONS, {
    'coupée-sur-le-pc': 'La personne devant le téléphone a mis fin à la session.',
    'expulsée': 'La personne devant le téléphone t’a déconnecté. Tu pourras te reconnecter dans quelques minutes.',
    'refusée-sur-le-pc': 'Les connexions sont désactivées dans l’app MySleep du téléphone.',
    'pc-déconnecté': "Le téléphone s'est déconnecté (plus d'Internet, ou app arrêtée par Android).",
    'canal-coupé': 'Le téléphone a perdu sa connexion avec MySleep.',
    'erreur-agent': "L'app MySleep du téléphone a rencontré une erreur pendant la session.",
  });
  $('#btn-stop').dataset.tip = 'Fermer la session';
  $('#btn-more').dataset.tip = 'Qualité, presse-papiers…';
  $('#btn-clip-send').querySelector('b').textContent = 'Envoyer au téléphone';
  $('#btn-clip-get').querySelector('b').textContent = 'Récupérer du téléphone';
}
for (const b of document.querySelectorAll('[data-nav]')) {
  b.addEventListener('click', () => { sendCtl({ t: 'nav', a: b.dataset.nav }); video.focus(); });
}

function applyLimits() {
  const sel = $('#quality');
  for (const opt of sel.options) {
    const premiumOnly = opt.value === 'max' && limits.maxHeight < 2160;
    opt.disabled = premiumOnly;
    if (premiumOnly) opt.textContent = 'Max · jusqu’à 4K 120, avec Premium';
  }
  if (sel.selectedOptions[0]?.disabled) sel.value = 'fluide';
  if (limits.maxFps <= 30) {
    const fluide = [...sel.options].find((o) => o.value === 'fluide');
    fluide.textContent = 'Fluide · 30 images par seconde (60 avec Premium)';
  }
  const file = $('#btn-file');
  file.classList.toggle('is-locked', !limits.fileTransfer);
  if (!limits.fileTransfer) {
    file.dataset.tip = 'Envoi de fichiers : réservé à Premium';
    file.querySelector('span').textContent = 'réservé à Premium';
  }
  if (endsAt) {
    $('#timer').hidden = false;
    const tick = () => {
      const left = Math.max(0, endsAt - Date.now());
      const h = Math.floor(left / 3600_000);
      const min = Math.floor((left % 3600_000) / 60_000);
      $('#timer').textContent = `Gratuit : ${h} h ${String(min).padStart(2, '0')} restantes`;
      if (left <= 5 * 60_000 && !tick.warned) { tick.warned = true; toast('Il reste 5 minutes de session.', 'info'); }
    };
    tick();
    setInterval(tick, 20_000);
  }
}

/* ---------- Envoi de fichiers (Premium) ---------- */
let sending = null;
async function sendFile(file) {
  if (!limits?.fileTransfer) { toast("L'envoi de fichiers fait partie de Premium.", 'error'); return; }
  if (sending) { toast('Un fichier est déjà en cours d’envoi.', 'error'); return; }
  if (file.size > 2 * 1024 ** 3) { toast('Fichier trop gros (2 Go maximum).', 'error'); return; }
  if (channel?.readyState !== 'open') return;
  sending = { name: file.name, size: file.size, sent: 0 };
  sendCtl({ t: 'file-start', name: file.name, size: file.size });
  const CHUNK = 16 * 1024;
  let offset = 0;
  while (offset < file.size && !ended) {
    if (channel.bufferedAmount > 4 * 1024 * 1024) {
      await new Promise((r) => channel.addEventListener('bufferedamountlow', r, { once: true }));
    }
    const buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
    channel.send(buf);
    offset += buf.byteLength;
    sending.sent = offset;
    $('#timer').hidden = false;
    $('#timer').textContent = `Envoi de ${file.name} : ${Math.floor((offset / file.size) * 100)} %`;
  }
  sendCtl({ t: 'file-end' });
}
function fileDone(m) {
  sending = null;
  $('#timer').hidden = !endsAt;
  toast(m.ok ? `Fichier enregistré sur le PC : Téléchargements\\MySleep\\${m.name}` : (m.error || 'Le PC n’a pas pu enregistrer le fichier.'), m.ok ? 'ok' : 'error');
}
$('#file-input').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) sendFile(f);
});
const stage = $('#stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); $('#drop').hidden = false; });
stage.addEventListener('dragleave', (e) => { if (e.target === $('#drop')) $('#drop').hidden = true; });
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  $('#drop').hidden = true;
  const f = e.dataTransfer.files[0];
  if (f) sendFile(f);
});

/* ---------- Mesures en direct (phase 9) ---------- */
let agentStats = null;
let statsTimer = 0;
let prev = null;
const statsBox = $('#stats');
$('#btn-stats').addEventListener('click', () => {
  statsBox.hidden = !statsBox.hidden;
  $('#btn-stats').setAttribute('aria-pressed', String(!statsBox.hidden));
});

/* Le PC envoie du H.264 (carte graphique) mais ce navigateur n'en décode plus aucune image (au début, ou
   en cours de route : décodeur matériel de Chrome qui lâche) : on lui demande de repasser en VP8 au lieu de
   laisser une image figée. Surveillé pendant toute la session ; une seule demande. */
function watchDecoding() {
  let stuck = 0;
  let lastPackets = 0;
  let lastFrames = 0;
  const timer = setInterval(async () => {
    if (!pc || ended) { clearInterval(timer); return; }
    let inb = null;
    const codecs = new Map();
    (await pc.getStats()).forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') inb = r;
      if (r.type === 'codec') codecs.set(r.id, r.mimeType);
    });
    if (!inb) return;
    // Tant que rien n'est décodé, Chrome n'indique pas toujours le codec : on se fie aux paquets reçus.
    const codec = codecs.get(inb.codecId) || '';
    if (codec && !/h264/i.test(codec)) { clearInterval(timer); return; } // déjà en VP8 : rien à surveiller
    const packets = inb.packetsReceived || 0;
    const frames = inb.framesDecoded || 0;
    // Des paquets arrivent (au moins ~1 image/s même écran immobile) mais aucune image n'est décodée.
    if (packets - lastPackets > 15 && frames === lastFrames) stuck++;
    else stuck = 0;
    lastPackets = packets;
    lastFrames = frames;
    if (stuck >= 3) {
      clearInterval(timer);
      sendCtl({ t: 'vp8' });
    }
  }, 1000);
}

function startStatsLoop() {
  statsTimer = setInterval(collectStats, 1000);
}
function stopStatsLoop() { clearInterval(statsTimer); clearInterval(pingTimer); }

async function collectStats() {
  if (!pc) return;
  const report = await pc.getStats();
  let video = null;
  let pair = null;
  let local = null;
  const byId = new Map();
  report.forEach((s) => {
    byId.set(s.id, s);
    if (s.type === 'inbound-rtp' && s.kind === 'video') video = s;
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
  });
  if (pair) local = byId.get(pair.localCandidateId);
  const now = { t: performance.now(), lost: video?.packetsLost || 0, recv: video?.packetsReceived || 0, bytes: video?.bytesReceived || 0 };
  let loss = 0;
  let kbps = 0;
  if (prev) {
    const dl = now.lost - prev.lost;
    const dr = now.recv - prev.recv;
    loss = dl + dr > 0 ? Math.max(0, dl) / (dl + dr) : 0;
    kbps = Math.round(((now.bytes - prev.bytes) * 8) / (now.t - prev.t));
  }
  prev = now;
  const iceRtt = pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
  const rtt = measuredRtt() ?? iceRtt;
  const jitter = video?.jitterBufferDelay && video?.jitterBufferEmittedCount
    ? Math.round((video.jitterBufferDelay / video.jitterBufferEmittedCount) * 1000) : null;
  const decode = video?.totalDecodeTime && video?.framesDecoded
    ? Math.round((video.totalDecodeTime / video.framesDecoded) * 1000 * 10) / 10 : null;
  const relay = local?.candidateType === 'relay';

  // Débit adaptatif : on dit au PC combien de paquets se perdent (il baisse ou remonte le débit).
  sendCtl({ t: 'net', loss, rtt });

  const dot = $('#net-dot');
  dot.dataset.level = rtt == null ? '' : rtt < 40 && loss < 0.01 ? 'good' : rtt < 100 && loss < 0.04 ? 'mid' : 'bad';
  dot.title = rtt == null ? '' : `Réseau : ${rtt} ms aller-retour, ${(loss * 100).toFixed(1)} % de pertes`;
  $('#net-label').textContent = rtt == null ? 'Qualité du réseau inconnue'
    : `Réseau ${dot.dataset.level === 'good' ? 'bon' : dot.dataset.level === 'mid' ? 'moyen' : 'faible'}, ${rtt} ms`;

  if (statsBox.hidden) return;
  const a = agentStats || {};
  const rows = [
    ['Image', video?.frameWidth ? `${video.frameWidth}×${video.frameHeight}` : '—'],
    ['Images/s reçues', video?.framesPerSecond != null ? `${Math.round(video.framesPerSecond)} (PC : ${a.fps ?? '—'} / ${a.targetFps ?? '—'})` : '—'],
    ['Débit', `${kbps} kb/s (cible ${a.targetKbps ?? '—'})`],
    ['Aller-retour réseau', rtt != null ? `${rtt} ms` : '—'],
    ['Pertes', `${(loss * 100).toFixed(1)} %`],
    ['Encodage sur le PC', a.encodeMs != null ? `${a.encodeMs} ms/image${a.speed ? ` (vitesse ${-a.speed})` : ''}` : '—'],
    ['Paquets perdus renvoyés', a.resent != null ? `${a.resent}${a.keyFrames ? ` · ${a.keyFrames} image(s) complète(s)` : ''}` : '—'],
    ['Décodage ici', decode != null ? `${decode} ms/image` : '—'],
    ['Tampon de lecture', jitter != null ? `${jitter} ms` : '—'],
    ['Liaison', local ? (relay ? 'Relais TURN (Premium)' : local.candidateType === 'host' ? 'Directe (réseau local)' : 'Directe (Internet)') : '—'],
    ['Codec', a.codec || 'VP8 temps réel + Opus'],
    ['Souris et clavier', a.input ? `${a.input.received} reçues par le PC · ${a.input.applied} appliquées${a.input.refused ? ` · ${a.input.refused} bloquées par Windows` : ''}` : '—'],
  ];
  statsBox.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    return [dt, dd];
  }));
}

/* ---------- Démarrage ---------- */
async function main() {
  hydrateArt();
  initTips();
  const saved = localStorage.getItem('ms-quality');
  if (saved && [...$('#quality').options].some((o) => o.value === saved)) $('#quality').value = saved;
  renderQuality();
  showSound();
  if (!machineId) { finish('Aucun PC choisi.', false); return; }
  if (!('RTCPeerConnection' in window)) { finish('Ce navigateur ne gère pas WebRTC. Utilise Chrome, Edge ou Firefox récents.'); return; }
  try {
    await get('/api/account/me'); // redirige vers la connexion si la session a expiré
  } catch (err) {
    if (err.status === 401) { location.href = '/login.html'; return; }
  }
  try {
    await openLive();
  } catch (err) {
    finish(err.message, true);
    return;
  }
  send({ type: 'session-start', machineId, profile: $('#quality').value });
}

addEventListener('pagehide', () => { if (sessionId && !ended) send({ type: 'session-stop', sessionId }); });
main();
