// Liaison entre le site et l'agent Windows.
//
// 1. Sur le site, l'utilisateur connecté demande un code de liaison (valable 10 minutes).
// 2. Il tape ce code dans l'agent, qui l'échange contre un jeton secret propre à ce PC.
// 3. L'agent envoie ensuite un « battement de cœur » toutes les 30 secondes avec ce jeton.
//
// Le serveur ne stocke que l'empreinte SHA-256 du jeton. Aucune commande n'est envoyée
// à l'agent pour l'instant : il ne fait que dire s'il est allumé.
import { Router } from 'express';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { db, save, touch, findUserById } from '../db.js';
import { randomToken, sha256, randomId, rateLimit, safeEqual } from '../security.js';
import { requireAuth } from '../sessions.js';
import { planOf } from '../plans.js';
import { wakeView } from '../wake.js';

export const agent = Router();

const PAIR_MINUTES = 10;
const HEARTBEAT_SECONDS = 30;
// Sans nouvelles depuis 2,5 battements, on ne sait plus : « NON DISPONIBLE ».
const STALE_MS = HEARTBEAT_SECONDS * 2.5 * 1000;
// Canal temps réel (live.js) : PC connectés en ce moment et avis de changement.
export const liveMachines = new Set();
export const machineEvents = new EventEmitter();
export const notifyUser = (userId) => machineEvents.emit('changed', userId);

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O ni 1/I/L

function pairingCode() {
  let s = '';
  for (const b of crypto.randomBytes(8)) s += ALPHABET[b % ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** État affiché : uniquement ce que l'agent a réellement dit, et quand. */
/** Un autre PC du compte, connecté en temps réel depuis la même adresse Internet (même box) ? */
export function relayFor(user, m) {
  if (!m.lastIp) return null;
  return (user?.machines || []).find((x) => x.id !== m.id && liveMachines.has(x.id) && x.lastIp === m.lastIp && platformOf(x) === 'windows') || null;
}

/** Windows (agent PC) ou Android (application téléphone) : décide des options affichées sur le site. */
export function platformOf(m) {
  return m.info?.platform === 'android' || /^android/i.test(m.os || '') ? 'android' : 'windows';
}

export function machineView(m, index, limit, user = null) {
  const live = liveMachines.has(m.id);
  const fresh = live || (m.lastSeen && Date.now() - m.lastSeen < STALE_MS);
  let state = 'unavailable';
  if (m.reported === 'online' && fresh) state = 'online';
  else if (m.reported === 'sleeping') state = 'sleeping';
  else if (m.reported === 'offline') state = 'offline';
  if (!live && m.wake?.wakingUntil > Date.now()) state = 'waking';
  const premium = user ? planOf(user).id === 'premium' : false;
  return {
    id: m.id,
    name: m.name,
    os: m.os,
    platform: platformOf(m),
    version: m.version,
    pairedAt: m.pairedAt,
    lastSeen: m.lastSeen,
    reportedAt: m.reportedAt,
    state,
    wake: wakeView(m, { relayLive: Boolean(relayFor(user, m)), premium }),
    locked: index >= limit, // au-delà de la limite de l'offre (ex. après la fin de Premium)
    live,
    info: m.info || null,
  };
}

// --- Côté site (session complète obligatoire) ---
agent.get('/api/account/machines', requireAuth, (req, res) => {
  const user = findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Compte introuvable.', code: 'stage' });
  const limit = planOf(user).limits.machines;
  const list = (user.machines || []).map((m, i) => machineView(m, i, limit, user));
  const pairing = (db.pairings || []).find((p) => p.userId === user.id && p.expiresAt > Date.now());
  res.json({ machines: list, limit, pairingExpiresAt: pairing?.expiresAt || null });
});

agent.post('/api/account/machines/pairing-code', requireAuth, (req, res) => {
  const user = findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Compte introuvable.', code: 'stage' });
  const plan = planOf(user);
  if ((user.machines || []).length >= plan.limits.machines) {
    return res.status(403).json({
      error: plan.id === 'premium'
        ? `Tu as déjà ${plan.limits.machines} PC reliés, le maximum. Oublie un PC pour en relier un autre.`
        : 'L’offre gratuite permet de relier 1 PC. Passe à Premium pour en relier jusqu’à 5.',
      code: 'machine_limit',
    });
  }
  if (!rateLimit(`pair-code:${user.id}`, 10, 60 * 60_000)) return res.status(429).json({ error: 'Trop de codes demandés. Réessaie dans une heure.' });
  const code = pairingCode();
  db.pairings = (db.pairings || []).filter((p) => p.userId !== user.id && p.expiresAt > Date.now());
  const expiresAt = Date.now() + PAIR_MINUTES * 60_000;
  db.pairings.push({ codeHash: sha256(normCode(code)), userId: user.id, expiresAt, attempts: 0 });
  save();
  res.json({ code, expiresAt });
});

agent.delete('/api/account/machines/:id', requireAuth, (req, res) => {
  const user = findUserById(req.session.userId);
  const before = (user?.machines || []).length;
  if (user) user.machines = (user.machines || []).filter((m) => m.id !== req.params.id);
  save();
  machineEvents.emit('forgotten', req.params.id);
  if (user) notifyUser(user.id);
  res.json({ ok: (user?.machines || []).length < before });
});

// --- Côté agent (pas de cookie : jeton secret dans l'en-tête Authorization) ---
const cleanText = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);

agent.post('/api/agent/pair', (req, res) => {
  if (!rateLimit(`pair:${req.ip}`, 10, 15 * 60_000)) return res.status(429).json({ error: 'Trop de tentatives. Réessaie dans 15 minutes.' });
  const hash = sha256(normCode(req.body?.code));
  db.pairings = (db.pairings || []).filter((p) => p.expiresAt > Date.now());
  const pairing = db.pairings.find((p) => safeEqual(p.codeHash, hash));
  if (!pairing) return res.status(400).json({ error: 'Code inconnu ou expiré. Demande un nouveau code sur le site.' });
  const user = findUserById(pairing.userId);
  db.pairings = db.pairings.filter((p) => p !== pairing); // un code ne sert qu'une fois
  if (!user) { save(); return res.status(400).json({ error: 'Compte introuvable.' }); }
  if ((user.machines || []).length >= planOf(user).limits.machines) {
    save();
    return res.status(403).json({ error: 'Limite de PC atteinte pour ce compte.' });
  }
  const token = randomToken(32);
  const machine = {
    id: randomId(),
    name: cleanText(req.body?.name, 40) || 'Mon PC',
    os: cleanText(req.body?.os, 80),
    version: cleanText(req.body?.version, 20),
    tokenHash: sha256(token),
    pairedAt: Date.now(),
    lastSeen: null,
    reported: null,
    reportedAt: null,
  };
  user.machines = [...(user.machines || []), machine];
  save();
  console.log(`[MySleep] PC relié : « ${machine.name} » au compte ${user.username}`);
  notifyUser(user.id);
  res.json({ agentId: machine.id, token, account: user.username, heartbeatSeconds: HEARTBEAT_SECONDS });
});

// Délier depuis le PC lui-même : le jeton est révoqué tout de suite (le PC disparaît du compte),
// la connexion temps réel est fermée et la session en cours s'arrête. Sans ça, un PC « délié »
// localement restait joignable avec son ancien jeton.
agent.post('/api/agent/unpair', (req, res) => {
  const found = findMachineByToken(req);
  if (!found) return res.json({ ok: true, already: true }); // déjà oublié : rien à faire
  const { user, machine } = found;
  user.machines = (user.machines || []).filter((m) => m !== machine);
  save();
  console.log(`[MySleep] PC délié depuis le PC : « ${machine.name} » (compte ${user.username})`);
  machineEvents.emit('forgotten', machine.id);
  notifyUser(user.id);
  res.json({ ok: true });
});

export function findMachineByToken(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const hash = sha256(m[1]);
  for (const user of db.users) {
    const machine = (user.machines || []).find((x) => safeEqual(x.tokenHash, hash));
    if (machine) return { user, machine };
  }
  return null;
}

/** Matériel décrit par l'agent : seulement des textes et nombres courts, en nombre limité. */
export function sanitizeInfo(info) {
  if (!info || typeof info !== 'object') return null;
  const num = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);
  const screens = Array.isArray(info.screens) ? info.screens.slice(0, 6).map((s) => ({
    width: num(s?.width, 16384), height: num(s?.height, 16384), hz: num(s?.hz, 1000), primary: Boolean(s?.primary),
  })).filter((s) => s.width && s.height) : [];
  const network = info.network && typeof info.network === 'object' ? {
    kind: ['wifi', 'ethernet', 'autre'].includes(info.network.kind) ? info.network.kind : 'autre',
    adapter: cleanText(info.network.adapter, 80),
    mbps: num(info.network.mbps, 100000),
  } : null;
  return {
    platform: info.platform === 'android' ? 'android' : 'windows',
    model: cleanText(info.model, 60),
    cpu: cleanText(info.cpu, 80),
    gpus: Array.isArray(info.gpus) ? info.gpus.slice(0, 4).map((g) => cleanText(g, 80)).filter(Boolean) : [],
    ramGb: num(info.ramGb, 4096),
    screens,
    network,
    updatedAt: Date.now(),
  };
}

agent.post('/api/agent/heartbeat', (req, res) => {
  const found = findMachineByToken(req);
  if (!found) return res.status(401).json({ error: 'PC inconnu : il a été oublié depuis le site.', code: 'unpaired' });
  const { user, machine } = found;
  const state = ['online', 'sleeping', 'offline'].includes(req.body?.state) ? req.body.state : 'online';
  const before = JSON.stringify([machine.reported, machine.version, machine.name, machine.info]);
  machine.reported = state;
  machine.reportedAt = Date.now();
  machine.lastSeen = Date.now();
  if (req.body?.version) machine.version = cleanText(req.body.version, 20);
  if (req.body?.name) machine.name = cleanText(req.body.name, 40) || machine.name;
  if (req.body?.info) machine.info = sanitizeInfo(req.body.info);
  // Un battement de cœur identique au précédent n'est pas écrit tout de suite (base gratuite ménagée).
  if (JSON.stringify([machine.reported, machine.version, machine.name, machine.info]) !== before) save();
  else touch();
  notifyUser(user.id);
  const plan = planOf(user);
  const index = user.machines.indexOf(machine);
  res.json({
    ok: true,
    account: user.username,
    plan: plan.id,
    limits: plan.limits,
    locked: index >= plan.limits.machines,
    heartbeatSeconds: HEARTBEAT_SECONDS,
  });
});
