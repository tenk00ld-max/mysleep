// Canal temps réel (WebSocket), phase 4.
//
//   /api/agent/ws : connexion permanente ouverte PAR l'agent (sortante, rien à ouvrir sur la box).
//                   Authentifiée par le jeton secret du PC (en-tête Authorization).
//   /api/live     : connexion du navigateur connecté (cookie de session + même origine).
//
// Le navigateur ne parle jamais directement à l'agent : chaque message passe par le serveur,
// qui vérifie que le PC appartient bien au compte. L'agent n'accepte qu'une liste fermée
// de messages (aujourd'hui : « ping »). Aucune commande Windows n'est transmise.
import { WebSocketServer } from 'ws';
import { db, save, findUserById } from './db.js';
import { loadSession } from './sessions.js';
import { rateLimit, randomId } from './security.js';
import { planOf } from './plans.js';
import {
  findMachineByToken, liveMachines, machineEvents, machineView, sanitizeInfo,
} from './routes/agent.js';

const PING_MS = 25_000; // garde la connexion ouverte (proxys, Render) et détecte les coupures
const agents = new Map(); // machineId → { ws, userId, machine }
const browsers = new Map(); // userId → Set<ws>
const pendingPings = new Map(); // id → { browser, machineId, timer }

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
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
  const machines = (user.machines || []).map((m, i) => machineView(m, i, limit));
  for (const ws of set) send(ws, { type: 'machines', machines, limit });
}
machineEvents.on('changed', pushMachines);
machineEvents.on('forgotten', (machineId) => {
  const a = agents.get(machineId);
  if (a) { send(a.ws, { type: 'bye', reason: 'unpaired' }); a.ws.close(4001, 'unpaired'); }
});

// --- Côté agent ---
function onAgent(ws, user, machine) {
  // Une seule connexion par PC : la nouvelle remplace l'ancienne.
  agents.get(machine.id)?.ws.close(4000, 'replaced');
  agents.set(machine.id, { ws, userId: user.id, machine });
  liveMachines.add(machine.id);
  machine.lastSeen = Date.now();
  machine.reported = 'online';
  machine.reportedAt = Date.now();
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
      save();
      pushMachines(user.id);
    } else if (msg.type === 'pong' && typeof msg.id === 'string') {
      const p = pendingPings.get(msg.id);
      if (p && p.machineId === machine.id) {
        clearTimeout(p.timer);
        pendingPings.delete(msg.id);
        send(p.browser, { type: 'ping-result', machineId: machine.id, ok: true, nonce: p.nonce });
      }
    }
  });
  ws.on('close', () => {
    if (agents.get(machine.id)?.ws !== ws) return; // remplacée entre-temps
    agents.delete(machine.id);
    liveMachines.delete(machine.id);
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
    if (msg?.type !== 'ping' || typeof msg.machineId !== 'string') return;
    if (!rateLimit(`live-ping:${userId}`, 20, 60_000)) {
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
    pendingPings.set(id, { browser: ws, machineId: msg.machineId, timer, nonce });
    send(a.ws, { type: 'ping', id });
  });
  ws.on('close', () => {
    browsers.get(userId)?.delete(ws);
    if (!browsers.get(userId)?.size) browsers.delete(userId);
  });
}

// Vérifie régulièrement que chaque connexion répond encore, et que les sessions sont valides.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
  for (const [, set] of browsers) {
    for (const ws of set) if (!sessionStillValid(ws.session)) ws.close(4401, 'session');
  }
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
        onAgent(ws, found.user, found.machine);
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
        onBrowser(ws, session);
      });
    }

    reject(socket, 404, 'Not Found');
  });
}
