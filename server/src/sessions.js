// Sessions temporaires stockées côté serveur.
// Le navigateur ne garde qu'un jeton aléatoire (cookie HttpOnly) ; le serveur n'en garde que l'empreinte SHA-256.
//
// Étapes possibles d'une session (stage) :
//   profile     : e-mail vérifié, il reste à choisir pseudo + mot de passe
//   totp-setup  : compte créé, il reste à activer la double authentification
//   totp        : mot de passe correct, il reste à saisir le code A2F
//   full        : connecté
//
// « Rester connecté » (remember) : choisi par la personne à la connexion. La session complète dure
// alors 30 jours sans venir (90 jours au plus) au lieu de 4 h (24 h au plus). Elle reste visible
// et révocable dans Profil → Sessions, et l'A2F est toujours demandée à la connexion.
import { db, save, touch } from './db.js';
import { config } from './config.js';
import { randomToken, sha256, randomId } from './security.js';

const COOKIE = 'ms_sid';
const H = 3600_000;

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setCookie(res, name, value, { maxAgeSec, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (config.secureCookies) parts.push('Secure');
  if (maxAgeSec !== undefined) parts.push(`Max-Age=${maxAgeSec}`);
  res.append('Set-Cookie', parts.join('; '));
}

const clientInfo = (req) => ({
  ip: req.ip || req.socket.remoteAddress || '',
  userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
});

const D = 24 * H;

function expiryFor(stage, createdAt, remember) {
  const now = Date.now();
  if (stage !== 'full') return now + config.session.pendingMinutes * 60_000;
  if (remember) return Math.min(now + config.session.rememberIdleDays * D, createdAt + config.session.rememberMaxDays * D);
  return Math.min(now + config.session.idleHours * H, createdAt + config.session.absoluteHours * H);
}

/** Crée une nouvelle session (et remplace celle du navigateur si elle existe). */
export function startSession(req, res, { stage, userId = null, pendingId = null, data = {}, remember = false }) {
  destroyCurrent(req, res, { keepCookie: true });
  const token = randomToken();
  const createdAt = Date.now();
  const session = {
    id: randomId(), tokenHash: sha256(token), stage, userId, pendingId, data,
    createdAt, lastSeen: createdAt, expiresAt: expiryFor(stage, createdAt, remember), attempts: 0, remember: Boolean(remember),
    ...clientInfo(req),
  };
  db.sessions.push(session);
  save();
  // Sans « rester connecté » : cookie de navigateur, effacé à la fermeture de Chrome.
  setCookie(res, COOKIE, token, { maxAgeSec: remember ? config.session.rememberMaxDays * 86400 : undefined });
  req.session = session;
  return session;
}

/**
 * Passe une session à l'étape suivante. Le jeton est renouvelé à chaque changement
 * d'étape (protection contre la fixation de session).
 */
export function advanceSession(req, res, changes) {
  const old = req.session;
  const data = { ...(old?.data || {}), ...(changes.data || {}) };
  return startSession(req, res, {
    stage: changes.stage,
    userId: changes.userId ?? old?.userId ?? null,
    pendingId: changes.pendingId ?? null,
    data,
    remember: changes.remember ?? old?.remember ?? false,
  });
}

export function updateSessionData(session, data) {
  session.data = { ...session.data, ...data };
  save();
}

/** Middleware : attache req.session si le cookie correspond à une session valide. */
export function loadSession(req, _res, next) {
  const token = parseCookies(req)[COOKIE];
  req.session = null;
  if (token) {
    const hash = sha256(token);
    const now = Date.now();
    const s = db.sessions.find((x) => x.tokenHash === hash);
    if (s && s.expiresAt > now) {
      s.lastSeen = now;
      s.expiresAt = expiryFor(s.stage, s.createdAt, s.remember);
      touch(); // prolongation de session : pas besoin d'écrire à chaque clic
      req.session = s;
    } else if (s) {
      removeSessions((x) => x === s);
    }
  }
  next();
}

// Prévenu quand des sessions disparaissent (le canal temps réel coupe alors les onglets concernés).
const removedListeners = [];
export const onSessionsRemoved = (fn) => removedListeners.push(fn);

export function removeSessions(predicate) {
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => !predicate(s));
  if (db.sessions.length !== before) {
    save();
    for (const fn of removedListeners) queueMicrotask(fn);
  }
  return before - db.sessions.length;
}

export function destroyCurrent(req, res, { keepCookie = false } = {}) {
  if (req.session) removeSessions((s) => s.id === req.session.id);
  req.session = null;
  if (!keepCookie) setCookie(res, COOKIE, '', { maxAgeSec: 0 });
}

// Nettoyage périodique des sessions et inscriptions expirées.
setInterval(() => {
  const now = Date.now();
  removeSessions((s) => s.expiresAt <= now);
  const before = db.pending.length;
  db.pending = db.pending.filter((p) => p.expiresAt > now);
  if (db.pending.length !== before) save();
}, 5 * 60_000).unref();

// --- Gardes pour les routes ---
export function requireStage(...stages) {
  return (req, res, next) => {
    if (req.session && stages.includes(req.session.stage)) return next();
    res.status(401).json({ error: 'Session expirée ou étape invalide. Recommence la connexion.', code: 'stage' });
  };
}

export const requireAuth = requireStage('full');
