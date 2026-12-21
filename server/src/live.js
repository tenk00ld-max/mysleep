// Canal temps réel (WebSocket), phase 4.
//
//   /api/agent/ws : connexion permanente ouverte PAR l'agent (sortante, rien à ouvrir sur la box).
//                   Authentifiée par le jeton secret du PC (en-tête Authorization).
//   /api/live     : connexion du navigateur connecté (cookie de session + même origine).
//
// Le navigateur ne parle jamais directement à l'agent : chaque message passe par le serveur,
// qui vérifie que le PC appartient bien au compte. L'agent n'accepte qu'une liste fermée
// de messages (ping, session à distance, réveil). Aucune commande Windows n'est transmise.
//
// Session de bureau à distance (phase 5) : le serveur ne fait que présenter le navigateur et
// le PC l'un à l'autre (« signalisation »). L'image, le son et la souris passent ensuite en
// WebRTC, chiffrés de bout en bout entre le PC et le navigateur.
import { WebSocketServer } from 'ws';
import { db, save, findUserById } from './db.js';
import { loadSession, onSessionsRemoved } from './sessions.js';
import { rateLimit, randomId } from './security.js';
import { planOf } from './plans.js';
import { iceServersFor } from './ice.js';
import { recordConnection, finishConnection } from './connections.js';
import { capabilities, WAKE_TEST_DELAY_S, WOL_PACKET_AFTER_MS, WAKING_MS } from './wake.js';
import { config } from './config.js';
import { sendConnectionAlert } from './mailer.js';
import {
  findMachineByToken, liveMachines, machineEvents, machineView, platformOf, sanitizeInfo, relayFor,
} from './routes/agent.js';

const PING_MS = 25_000; // garde la connexion ouverte (proxys, Render) et détecte les coupures
const agents = new Map(); // machineId → { ws, userId, machine }
const browsers = new Map(); // userId → Set<ws>
const pendingPings = new Map(); // id → { browser, machineId, timer }
const remoteSessions = new Map(); // sessionId → { id, userId, machineId, browser, timer, record }
const wakeRequests = new Map(); // id → { browser, machineId, action, timer }

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const PROFILES = ['eco', 'equilibre', 'fluide', 'max'];

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function parse(data) {
  try {
    const msg = JSON.parse(String(data));
    return msg && typeof msg.type === 'string' ? msg : null;
  } catch { return null; }
}

/** Envoie la liste à jour des PC à tous les onglets ouverts de ce compte. */
function pushMachines(userId) {
  const set = browsers.get(userId);
  if (!set?.size) return;
  const user = findUserById(userId);
  if (!user) return;
  const limit = planOf(user).limits.machines;
  const machines = (user.machines || []).map((m, i) => machineView(m, i, limit, user));
  for (const ws of set) send(ws, { type: 'machines', machines, limit });
}
machineEvents.on('changed', pushMachines);
machineEvents.on('forgotten', (machineId) => {
  // PC oublié (depuis le site ou depuis le PC) : toute session en cours s'arrête immédiatement.
  for (const r of [...remoteSessions.values()]) if (r.machineId === machineId) endRemote(r, 'pc-oublié');
  const a = agents.get(machineId);
  if (a) { send(a.ws, { type: 'bye', reason: 'unpaired' }); a.ws.close(4001, 'unpaired'); }
});

// --- Côté agent ---
function onAgent(ws, user, machine, ip) {
  // Une seule connexion par PC : la nouvelle remplace l'ancienne.
  agents.get(machine.id)?.ws.close(4000, 'replaced');
  agents.set(machine.id, { ws, userId: user.id, machine });
  liveMachines.add(machine.id);
  machine.lastSeen = Date.now();
  const wasAsleep = machine.reported === 'sleeping';
  machine.reported = 'online';
  machine.reportedAt = Date.now();
  if (ip) machine.lastIp = ip; // sert uniquement à trouver un relais de réveil sur la même box
  onWakeReconnect(user, machine, wasAsleep);
  save();
  const plan = planOf(user);
  send(ws, {
    type: 'welcome',
    account: user.username,
    plan: plan.id,
    limits: plan.limits,
    locked: user.machines.indexOf(machine) >= plan.limits.machines,
  });
  pushMachines(user.id);

  ws.on('pong', () => { ws.alive = true; machine.lastSeen = Date.now(); });
  ws.on('message', (data) => {
    ws.alive = true;
    machine.lastSeen = Date.now();
    const msg = parse(data);
    if (!msg) return;
    if (msg.type === 'hello' || msg.type === 'info') {
      machine.info = sanitizeInfo(msg.info);
      if (typeof msg.version === 'string') machine.version = msg.version.slice(0, 20);
      save();
      pushMachines(user.id);
    } else if (msg.type === 'state' && ['online', 'sleeping', 'offline'].includes(msg.state)) {
      machine.reported = msg.state;
      machine.reportedAt = Date.now();
      if (msg.state === 'sleeping') onWakeSleep(user, machine);
      save();
      pushMachines(user.id);
    } else if (['wake-report', 'wake-sent', 'wake-scheduled', 'wake-test-started'].includes(msg.type)) {
      onAgentWakeMessage(user, machine, msg);
    } else if (['rtc-offer', 'rtc-ice', 'session-ended', 'session-connected'].includes(msg.type)) {
      onAgentSessionMessage(machine.id, msg);
    } else if (msg.type === 'pong' && typeof msg.id === 'string') {
      const p = pendingPings.get(msg.id);
      if (p && p.machineId === machine.id) {
        clearTimeout(p.timer);
        pendingPings.delete(msg.id);
        // pcMs : la part serveur ↔ PC, pour que le navigateur sépare les deux moitiés du trajet.
        send(p.browser, { type: 'ping-result', machineId: machine.id, ok: true, nonce: p.nonce, pcMs: Math.round(performance.now() - p.sentAt) });
      }
    }
  });
  ws.on('close', () => {
    if (agents.get(machine.id)?.ws !== ws) return; // remplacée entre-temps
    agents.delete(machine.id);
    liveMachines.delete(machine.id);
    for (const r of [...remoteSessions.values()]) if (r.machineId === machine.id) endRemote(r, 'pc-déconnecté', false);
    // Coupure sans annonce de veille ou d'arrêt : on ne sait plus rien, donc « NON DISPONIBLE ».
    if (machine.reported === 'online') { machine.reported = 'lost'; machine.reportedAt = Date.now(); }
    save();
    pushMachines(user.id);
  });
}

// --- Côté navigateur ---
function sessionStillValid(session) {
  return db.sessions.some((s) => s.id === session.id && s.expiresAt > Date.now() && s.stage === 'full');
}

function onBrowser(ws, session) {
  const userId = session.userId;
  if (!browsers.has(userId)) browsers.set(userId, new Set());
  browsers.get(userId).add(ws);
  pushMachines(userId);

  ws.on('message', (data) => {
    // Session fermée depuis un autre appareil : on coupe.
    if (!sessionStillValid(session)) { ws.close(4401, 'session'); return; }
    const msg = parse(data);
    if (!msg) return;
    if (msg.type === 'ping') return onBrowserPing(ws, userId, msg);
    if (msg.type === 'session-start') return startRemote(ws, session, msg).catch((err) => {
      console.error('Session à distance :', err);
      send(ws, { type: 'session-error', error: 'Erreur du serveur.' });
    });
    if (msg.type === 'session-resume') return resumeRemote(ws, userId, msg);
    if (['rtc-answer', 'rtc-ice', 'session-stop'].includes(msg.type)) return onBrowserSessionMessage(ws, msg);
    if (['wake-diagnose', 'wake-test', 'wake-now', 'wake-schedule', 'wake-cancel'].includes(msg.type)) return onBrowserWake(ws, userId, msg);
  });
  ws.on('close', () => {
    // Le lien navigateur ↔ serveur a sauté, mais l'image passe en direct entre le navigateur et le PC :
    // on laisse 20 s à la page pour se reconnecter et reprendre la même session (session-resume).
    for (const r of [...remoteSessions.values()]) {
      if (r.browser !== ws) continue;
      if (!r.connected) { endRemote(r, 'navigateur-fermé'); continue; }
      r.browser = null;
      r.orphanTimer = setTimeout(() => endRemote(r, 'navigateur-fermé'), RESUME_GRACE_MS);
    }
    browsers.get(userId)?.delete(ws);
    if (!browsers.get(userId)?.size) browsers.delete(userId);
  });
}

const RESUME_GRACE_MS = 20_000;

/** La page revient après une coupure du lien avec le serveur : même compte, même session, rien d'autre. */
function resumeRemote(ws, userId, msg) {
  const r = typeof msg.sessionId === 'string' ? remoteSessions.get(msg.sessionId) : null;
  if (!r || r.userId !== userId || r.browser) {
    send(ws, { type: 'session-ended', sessionId: msg.sessionId, reason: 'navigateur-fermé' });
    return;
  }
  clearTimeout(r.orphanTimer);
  r.orphanTimer = null;
  r.browser = ws;
  send(ws, { type: 'session-resumed', sessionId: r.id });
}

function onBrowserPing(ws, userId, msg) {
  if (typeof msg.machineId !== 'string') return;
  if (!rateLimit(`live-ping:${userId}`, 30, 60_000)) {
    send(ws, { type: 'ping-result', machineId: msg.machineId, ok: false, error: 'Trop de tests, attends une minute.' });
    return;
  }
  const a = agents.get(msg.machineId);
  if (!a || a.userId !== userId) {
    send(ws, { type: 'ping-result', machineId: msg.machineId, ok: false, error: "Ce PC n'est pas connecté en temps réel." });
    return;
  }
  const id = randomId();
  const nonce = String(msg.nonce || '').slice(0, 40);
  const timer = setTimeout(() => {
    pendingPings.delete(id);
    send(ws, { type: 'ping-result', machineId: msg.machineId, ok: false, error: 'Le PC ne répond pas (5 s).', nonce });
  }, 5000);
  pendingPings.set(id, { browser: ws, machineId: msg.machineId, timer, nonce, sentAt: performance.now() });
  send(a.ws, { type: 'ping', id });
}

// --- Réveil à distance (phase 8) ---

function wakeReply(ws, machineId, action, ok, text) {
  send(ws, { type: 'wake-result', machineId, action, ok, text });
}

/** Envoie une demande à un agent et attend sa réponse (15 s au plus). */
function askAgent(agentWs, browser, machineId, action, payload, extra = {}) {
  const id = randomId();
  const timer = setTimeout(() => {
    wakeRequests.delete(id);
    wakeReply(browser, machineId, action, false, 'Le PC ne répond pas.');
  }, 15_000);
  wakeRequests.set(id, { browser, machineId, action, timer, ...extra });
  send(agentWs, { ...payload, id });
  return id;
}

function onBrowserWake(ws, userId, msg) {
  const action = msg.type.replace('wake-', '');
  const fail = (text) => wakeReply(ws, msg.machineId, action, false, text);
  if (!rateLimit(`wake:${userId}`, 20, 60_000)) return fail('Trop de demandes, attends une minute.');
  const user = findUserById(userId);
  const machine = (user?.machines || []).find((m) => m.id === msg.machineId);
  if (!machine) return fail('Ce PC ne fait pas partie de ton compte.');
  if (platformOf(machine) === 'android') return fail("Le réveil à distance concerne les PC. Un téléphone reste joignable tant que l'app MySleep tourne.");
  const plan = planOf(user);
  machine.wake ||= {};
  const w = machine.wake;
  const a = agents.get(machine.id);
  const relay = relayFor(user, machine);

  if (action === 'diagnose') {
    if (!a) return fail("Le PC doit être allumé, avec l'agent connecté, pour être analysé.");
    return askAgent(a.ws, ws, machine.id, action, { type: 'wake-diagnose' });
  }

  if (action === 'test') {
    const caps = capabilities(w.report);
    if (!a) return fail('Le PC doit être allumé pour lancer le test.');
    if (!caps) return fail("Lance d'abord l'analyse.");
    if (!['timer', 'wol'].includes(msg.mode)) return fail('Test inconnu.');
    if (msg.mode === 'timer' && !caps.timer) return fail("Ce PC ne peut pas se réveiller à heure fixe (voir l'analyse).");
    if (msg.mode === 'wol') {
      if (!caps.wol) return fail("La carte réseau de ce PC n'est pas prête pour le réveil réseau (voir l'analyse).");
      if (!relay) return fail('Il faut un autre PC MySleep allumé sur le même réseau pour envoyer le signal de réveil.');
    }
    if (remoteSessions.size && [...remoteSessions.values()].some((r) => r.machineId === machine.id)) return fail('Une session à distance est en cours sur ce PC.');
    return askAgent(a.ws, ws, machine.id, action, { type: 'wake-test', mode: msg.mode, delay: WAKE_TEST_DELAY_S }, { mode: msg.mode });
  }

  if (action === 'now') {
    if (a) return fail('Le PC est déjà allumé.');
    if (!w.verified?.wol) return fail("Le réveil réseau n'a jamais été vérifié sur ce PC : MySleep ne peut pas l'allumer.");
    if (!relay) return fail('Aucun autre PC MySleep allumé sur le même réseau pour envoyer le signal de réveil.');
    w.wakingUntil = Date.now() + WAKING_MS;
    save();
    pushMachines(userId);
    setTimeout(() => pushMachines(userId), WAKING_MS + 500).unref();
    return askAgent(agents.get(relay.id).ws, ws, machine.id, action, { type: 'wake-send', mac: w.report.adapter.mac });
  }

  if (action === 'schedule' || action === 'cancel') {
    if (!plan.limits.scheduledWake) return fail('Le réveil programmé fait partie de Premium.');
    if (!a) return fail('Le PC doit être allumé pour enregistrer (ou annuler) un réveil programmé.');
    if (action === 'cancel') {
      const s = (w.schedules || []).find((x) => x.id === msg.id);
      if (!s) return fail('Réveil introuvable.');
      return askAgent(a.ws, ws, machine.id, action, { type: 'wake-schedule', cancel: true }, { scheduleId: s.id });
    }
    const at = Number(msg.at);
    if (!Number.isFinite(at) || at < Date.now() + 3 * 60_000 || at > Date.now() + 60 * 86400_000) return fail('Choisis une heure entre 3 minutes et 60 jours à partir de maintenant.');
    if (!capabilities(w.report)?.timer) return fail("Ce PC ne peut pas se réveiller à heure fixe (lance l'analyse).");
    if ((w.schedules || []).filter((x) => x.at > Date.now()).length >= 10) return fail('10 réveils programmés au maximum.');
    return askAgent(a.ws, ws, machine.id, action, { type: 'wake-schedule', at }, { at });
  }
}

function onAgentWakeMessage(user, machine, msg) {
  const req = wakeRequests.get(msg.id);
  if (!req) return;
  // Une réponse « wake-sent » vient du PC relais, pas du PC à réveiller.
  const target = (user.machines || []).find((m) => m.id === req.machineId);
  if (!target || (msg.type !== 'wake-sent' && target.id !== machine.id)) return;
  wakeRequests.delete(msg.id);
  clearTimeout(req.timer);
  const w = (target.wake ||= {});
  const err = typeof msg.error === 'string' ? msg.error.slice(0, 200) : 'Erreur sur le PC.';

  if (msg.type === 'wake-report') {
    if (msg.ok === false) return wakeReply(req.browser, target.id, 'diagnose', false, err);
    w.report = sanitizeWakeReport(msg.report);
    w.reportAt = Date.now();
    save();
    pushMachines(user.id);
    return wakeReply(req.browser, target.id, 'diagnose', true, 'Analyse terminée.');
  }
  if (msg.type === 'wake-test-started') {
    if (msg.ok === false) return wakeReply(req.browser, target.id, 'test', false, err);
    w.test = { mode: req.mode, startedAt: Date.now(), id: msg.id };
    // Délai max : réveil attendu + 4 min de marge (Wi-Fi qui se reconnecte, agent qui redémarre).
    const limitMs = (req.mode === 'timer' ? WAKE_TEST_DELAY_S * 1000 : WOL_PACKET_AFTER_MS + 30_000) + 240_000;
    setTimeout(() => finishWakeTest(user, target, false, "Le PC n'est pas revenu à temps : le réveil n'a pas marché."), limitMs).unref();
    save();
    pushMachines(user.id);
    return wakeReply(req.browser, target.id, 'test', true, req.mode === 'timer'
      ? 'Le PC se met en veille ; il doit se réveiller seul dans 2 minutes. Garde cette page ouverte.'
      : 'Le PC se met en veille ; le signal de réveil partira dans 1 minute. Garde cette page ouverte.');
  }
  if (msg.type === 'wake-sent') {
    if (req.action === 'now') wakeReply(req.browser, target.id, 'now', msg.ok !== false, msg.ok !== false ? 'Signal de réveil envoyé par ton autre PC. Ton PC devrait apparaître en ligne d’ici 1 à 2 minutes.' : err);
    return;
  }
  if (msg.type === 'wake-scheduled') {
    if (msg.ok === false) return wakeReply(req.browser, target.id, req.action, false, err);
    if (req.action === 'cancel') w.schedules = (w.schedules || []).filter((s) => s.id !== req.scheduleId);
    else w.schedules = [...(w.schedules || []).filter((s) => s.at > Date.now()), { id: msg.id, at: req.at }].sort((a, b) => a.at - b.at);
    save();
    pushMachines(user.id);
    return wakeReply(req.browser, target.id, req.action, true, req.action === 'cancel' ? 'Réveil annulé.' : 'Réveil programmé enregistré sur le PC.');
  }
}

/** Seuls les champs attendus sont gardés (le rapport vient du PC). */
function sanitizeWakeReport(r) {
  if (!r || typeof r !== 'object') return null;
  const bool = (v) => (typeof v === 'boolean' ? v : null);
  const a = r.adapter && typeof r.adapter === 'object' ? r.adapter : null;
  const mac = typeof a?.mac === 'string' && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(a.mac) ? a.mac : null;
  return {
    sleepS3: bool(r.sleepS3), modernStandby: bool(r.modernStandby), hibernate: bool(r.hibernate),
    rtcWake: bool(r.rtcWake), fastStartup: bool(r.fastStartup),
    wakeTimers: [0, 1, 2].includes(r.wakeTimers) ? r.wakeTimers : null,
    adapter: a ? {
      name: String(a.name || '').slice(0, 80), kind: ['wifi', 'ethernet'].includes(a.kind) ? a.kind : 'autre',
      usb: bool(a.usb), mac, armed: bool(a.armed),
    } : null,
  };
}

/** Le PC annonce qu'il part en veille : pour un test réseau, le relais enverra le signal dans 1 minute. */
function onWakeSleep(user, machine) {
  const t = machine.wake?.test;
  if (!t || t.mode !== 'wol' || t.sleptAt) return;
  t.sleptAt = Date.now();
  setTimeout(() => {
    if (machine.wake?.test !== t || liveMachines.has(machine.id)) return;
    const relay = relayFor(user, machine);
    if (!relay) return finishWakeTest(user, machine, false, "L'autre PC du réseau s'est déconnecté pendant le test.");
    t.packetAt = Date.now();
    send(agents.get(relay.id).ws, { type: 'wake-send', id: randomId(), mac: machine.wake.report.adapter.mac });
  }, WOL_PACKET_AFTER_MS).unref();
}

/** Retour du PC : fin du réveil en cours, et vérification d'un test éventuel. */
function onWakeReconnect(user, machine, wasAsleep) {
  const w = machine.wake;
  if (!w) return;
  if (w.wakingUntil) {
    if (w.wakingUntil > Date.now() && wasAsleep) w.verified = { ...w.verified, wol: Date.now() };
    delete w.wakingUntil;
  }
  const t = w.test;
  if (!t || !wasAsleep) return;
  const now = Date.now();
  if (t.mode === 'timer') {
    const expected = t.startedAt + WAKE_TEST_DELAY_S * 1000;
    // Revenu trop tôt : quelqu'un a probablement réveillé le PC à la main, ce n'est pas une preuve.
    if (now < expected - 15_000) return finishWakeTest(user, machine, false, 'Le PC est revenu avant l’heure prévue (réveillé à la main ?). Recommence sans toucher au PC.');
    finishWakeTest(user, machine, true, 'Le PC s’est réveillé tout seul à l’heure prévue.');
  } else if (t.packetAt && now - t.packetAt < 150_000) {
    finishWakeTest(user, machine, true, 'Le PC s’est réveillé grâce au signal envoyé par ton autre PC.');
  } else {
    finishWakeTest(user, machine, false, 'Le PC est revenu sans le signal de réveil (réveillé à la main ?).');
  }
}

function finishWakeTest(user, machine, ok, detail) {
  const w = machine.wake;
  if (!w?.test) return;
  const mode = w.test.mode;
  delete w.test;
  w.lastTest = { mode, ok, at: Date.now(), detail };
  if (ok) w.verified = { ...w.verified, [mode]: Date.now() };
  save();
  pushMachines(user.id);
}

// --- Sessions de bureau à distance ---

/** Nom court de l'appareil (affiché sur le PC et dans l'historique), tiré du navigateur. */
function deviceName(ua = '') {
  const os = /CrOS/.test(ua) ? 'Chromebook' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Appareil';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navigateur';
  return `${browser} sur ${os}`;
}

async function startRemote(ws, session, msg) {
  const userId = session.userId;
  const fail = (error, code) => send(ws, { type: 'session-error', machineId: msg.machineId, error, code });
  if (typeof msg.machineId !== 'string') return fail('PC inconnu.');
  if (!rateLimit(`remote:${userId}`, 12, 60_000)) return fail('Trop de tentatives, attends une minute.');
  const user = findUserById(userId);
  const index = (user?.machines || []).findIndex((m) => m.id === msg.machineId);
  if (index < 0) return fail('Ce PC ne fait pas partie de ton compte.');
  const machine = user.machines[index];
  const plan = planOf(user);
  if (index >= plan.limits.machines) return fail('Ce PC est verrouillé : ton offre permet moins de PC.', 'locked');
  const a = agents.get(machine.id);
  if (!a || a.userId !== userId) return fail("Ce PC n'est pas joignable. Vérifie qu'il est allumé et que l'agent MySleep tourne.", 'offline');

  // Un seul visiteur à la fois par PC : la nouvelle session remplace l'ancienne.
  for (const r of [...remoteSessions.values()]) if (r.machineId === machine.id) endRemote(r, 'remplacée');

  const premium = plan.id === 'premium';
  const limits = {
    maxHeight: premium ? 2160 : 1080,
    maxFps: plan.limits.maxFps,
    fileTransfer: plan.limits.fileTransfer,
  };
  const { iceServers, relay } = await iceServersFor(plan.limits.priorityRelay);
  if (ws.readyState !== ws.OPEN) return;
  const profile = PROFILES.includes(msg.profile) ? msg.profile : 'equilibre';
  const id = randomId();
  const device = deviceName(ws.userAgent);
  const r = {
    id, userId, machineId: machine.id, browser: ws, connected: false, ip: ws.ip,
    record: recordConnection({
      id, userId, machineId: machine.id, machineName: machine.name, device,
      startedAt: Date.now(), relay, profile,
    }),
  };
  const hours = plan.limits.sessionHours;
  const endsAt = hours ? Date.now() + hours * 3600_000 : null;
  if (hours) r.timer = setTimeout(() => endRemote(r, 'durée-max'), hours * 3600_000);
  // Sans connexion WebRTC au bout de 45 s : on abandonne (le PC n'a pas pu joindre le navigateur).
  r.connectTimer = setTimeout(() => { if (!r.connected) endRemote(r, 'connexion-impossible'); }, 45_000);
  remoteSessions.set(id, r);

  send(ws, { type: 'session-ready', sessionId: id, machineId: machine.id, platform: platformOf(machine), iceServers, relay, limits, profile, endsAt });
  send(a.ws, {
    type: 'session-start', sessionId: id, viewer: `${user.username} (${device})`,
    profile, limits, iceServers,
  });
}

function onBrowserSessionMessage(ws, msg) {
  const r = remoteSessions.get(msg.sessionId);
  if (!r || r.browser !== ws) return;
  if (msg.type === 'session-stop') return endRemote(r, 'arrêtée');
  const a = agents.get(r.machineId);
  if (!a) return;
  if (msg.type === 'rtc-answer' && typeof msg.sdp === 'string' && msg.sdp.length < 20_000) {
    send(a.ws, { type: 'rtc-answer', sessionId: r.id, sdp: msg.sdp });
  } else if (msg.type === 'rtc-ice' && msg.candidate && typeof msg.candidate === 'object') {
    const c = msg.candidate;
    if (typeof c.candidate !== 'string' || c.candidate.length > 1000) return;
    send(a.ws, {
      type: 'rtc-ice', sessionId: r.id,
      candidate: { candidate: c.candidate, sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid.slice(0, 20) : null, sdpMLineIndex: Number.isInteger(c.sdpMLineIndex) ? c.sdpMLineIndex : 0 },
    });
  }
}

function onAgentSessionMessage(machineId, msg) {
  const r = remoteSessions.get(msg.sessionId);
  if (!r || r.machineId !== machineId) return;
  if (msg.type === 'session-ended') return endRemote(r, String(msg.reason || 'fin').slice(0, 40), false);
  if (msg.type === 'session-connected') {
    r.connected = true;
    r.record.connectedAt = Date.now();
    save();
    alertOwner(r);
    return;
  }
  if (msg.type === 'rtc-offer' && typeof msg.sdp === 'string' && msg.sdp.length < 20_000) {
    send(r.browser, { type: 'rtc-offer', sessionId: r.id, sdp: msg.sdp });
  } else if (msg.type === 'rtc-ice' && msg.candidate && typeof msg.candidate === 'object') {
    send(r.browser, { type: 'rtc-ice', sessionId: r.id, candidate: msg.candidate });
  }
}

/**
 * E-mail au propriétaire à chaque connexion réussie à un de ses PC (désactivable dans le profil).
 * Au plus un par PC toutes les 15 minutes : une reconnexion après une coupure ne renvoie pas d'e-mail.
 */
function alertOwner(r) {
  const user = findUserById(r.userId);
  if (!user?.email || user.alerts?.connections === false) return;
  if (!rateLimit(`alert-connexion:${r.machineId}`, 1, 15 * 60_000)) return;
  sendConnectionAlert(user.email, { machine: r.record.machineName, device: r.record.device, ip: r.ip, at: r.record.connectedAt })
    .catch((err) => console.error(`[MySleep] Alerte de connexion non envoyée : ${err.message}`));
}

function endRemote(r, reason, tellAgent = true) {
  if (!remoteSessions.has(r.id)) return;
  remoteSessions.delete(r.id);
  clearTimeout(r.timer);
  clearTimeout(r.connectTimer);
  clearTimeout(r.orphanTimer);
  finishConnection(r.record, reason);
  send(r.browser, { type: 'session-ended', sessionId: r.id, reason });
  if (tellAgent) {
    const a = agents.get(r.machineId);
    if (a) send(a.ws, { type: 'session-end', sessionId: r.id, reason });
  }
}

/** Fin de toutes les sessions d'un compte (ex. « déconnecter tous les appareils »). */
export function endRemoteSessionsOf(userId, reason) {
  for (const r of [...remoteSessions.values()]) if (r.userId === userId) endRemote(r, reason);
}

/** À appeler quand des sessions de connexion sont fermées : coupe tout de suite les onglets concernés. */
export function recheckBrowsers() {
  for (const [, set] of browsers) {
    for (const ws of set) if (!sessionStillValid(ws.session)) ws.close(4401, 'session');
  }
}

onSessionsRemoved(recheckBrowsers);

// Vérifie régulièrement que chaque connexion répond encore, et que les sessions sont valides.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
  recheckBrowsers();
}, PING_MS).unref();

function reject(socket, status, text) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/** Branche le canal temps réel sur le serveur HTTP. */
export function attachLive(server) {
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url, 'http://x').pathname;

    if (path === '/api/agent/ws') {
      const found = findMachineByToken(req);
      if (!found) return reject(socket, 401, 'Unauthorized');
      return wss.handleUpgrade(req, socket, head, (ws) => {
        ws.alive = true;
        const forwarded = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
        onAgent(ws, found.user, found.machine, forwarded || req.socket.remoteAddress);
      });
    }

    if (path === '/api/live') {
      // Même origine obligatoire (protection contre un site tiers qui ouvrirait la connexion).
      let sameOrigin = false;
      try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { sameOrigin = false; }
      if (!sameOrigin) return reject(socket, 403, 'Forbidden');
      loadSession(req, null, () => {});
      const session = req.session;
      if (!session || session.stage !== 'full') return reject(socket, 401, 'Unauthorized');
      return wss.handleUpgrade(req, socket, head, (ws) => {
        ws.alive = true;
        ws.session = session;
        ws.userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
        const forwarded = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
        ws.ip = (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
        onBrowser(ws, session);
      });
    }

    reject(socket, 404, 'Not Found');
  });
}
