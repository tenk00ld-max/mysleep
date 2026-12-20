// Espace connecté : profil, sécurité, sessions, PC, téléchargements.
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, save, findUserById, findUserByUsername } from '../db.js';
import { hashPassword, verifyPassword, passwordProblem, rateLimit } from '../security.js';
import { requireAuth, removeSessions, destroyCurrent } from '../sessions.js';
import { checkSecondFactor, generateRecoveryCodes, totpSetupPayload } from './auth.js';
import { verifyCode } from '../totp.js';
import { updateSessionData } from '../sessions.js';

export const account = Router();

const AVATARS = ['lune', 'mouton', 'chat', 'fantome', 'etoile', 'oreiller'];
const ACCENTS = ['lune', 'reve', 'aurore', 'menthe'];
const STATUSES = ['Endormi', 'En train de rêver', 'Sieste', 'Insomniaque', 'Réveillé'];

function currentUser(req, res, next) {
  const user = findUserById(req.session.userId);
  if (!user) {
    destroyCurrent(req, res);
    return res.status(401).json({ error: 'Compte introuvable.', code: 'stage' });
  }
  req.user = user;
  next();
}

account.use('/api/account', requireAuth, currentUser);

const publicUser = (u) => ({
  email: u.email,
  username: u.username,
  createdAt: u.createdAt,
  google: Boolean(u.googleId),
  totpEnabled: u.totp.enabled,
  recoveryLeft: u.totp.recovery.length,
  profile: u.profile,
});

account.get('/api/account/me', (req, res) => {
  res.json({ user: publicUser(req.user), options: { avatars: AVATARS, accents: ACCENTS, statuses: STATUSES } });
});

account.patch('/api/account/profile', (req, res) => {
  const u = req.user;
  const b = req.body || {};
  const p = { ...u.profile };

  if (b.displayName !== undefined) {
    const name = String(b.displayName).trim();
    if (name.length < 1 || name.length > 40) return res.status(400).json({ error: 'Le nom affiché fait 1 à 40 caractères.', field: 'displayName' });
    p.displayName = name;
  }
  if (b.bio !== undefined) {
    const bio = String(b.bio).trim();
    if (bio.length > 160) return res.status(400).json({ error: 'La bio fait 160 caractères au maximum.', field: 'bio' });
    p.bio = bio;
  }
  if (b.avatar !== undefined) {
    if (!AVATARS.includes(b.avatar)) return res.status(400).json({ error: 'Avatar inconnu.' });
    p.avatar = b.avatar;
  }
  if (b.accent !== undefined) {
    if (!ACCENTS.includes(b.accent)) return res.status(400).json({ error: 'Couleur inconnue.' });
    p.accent = b.accent;
  }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'Statut inconnu.' });
    p.status = b.status;
  }
  if (b.username !== undefined && b.username !== u.username) {
    const name = String(b.username).trim();
    if (!/^[a-zA-Z0-9_-]{3,20}$/.test(name)) {
      return res.status(400).json({ error: 'Le pseudo fait 3 à 20 caractères : lettres, chiffres, « - » et « _ ».', field: 'username' });
    }
    const other = findUserByUsername(name);
    if (other && other.id !== u.id) return res.status(400).json({ error: 'Ce pseudo est déjà pris.', field: 'username' });
    u.username = name;
  }
  u.profile = p;
  save();
  res.json({ user: publicUser(u) });
});

account.post('/api/account/password', async (req, res) => {
  const u = req.user;
  const { current = '', next = '', confirm = '' } = req.body || {};
  if (!rateLimit(`pwd:${u.id}`, 6, 15 * 60_000)) return res.status(429).json({ error: 'Trop de tentatives. Réessaie plus tard.' });
  if (!(await verifyPassword(String(current), u.passwordHash))) {
    return res.status(400).json({ error: 'Mot de passe actuel incorrect.', field: 'current' });
  }
  const problem = passwordProblem(String(next), { email: u.email, username: u.username });
  if (problem) return res.status(400).json({ error: problem, field: 'next' });
  if (next !== confirm) return res.status(400).json({ error: 'Les deux mots de passe ne sont pas identiques.', field: 'confirm' });
  u.passwordHash = await hashPassword(String(next));
  save();
  // Les autres appareils doivent se reconnecter.
  const closed = removeSessions((s) => s.userId === u.id && s.id !== req.session.id);
  res.json({ ok: true, closedSessions: closed });
});

account.post('/api/account/recovery-codes', (req, res) => {
  const u = req.user;
  if (!rateLimit(`rc:${u.id}`, 6, 15 * 60_000)) return res.status(429).json({ error: 'Trop de tentatives. Réessaie plus tard.' });
  if (checkSecondFactor(u, req.body?.code) !== 'totp') {
    return res.status(400).json({ error: "Code de l'application incorrect." });
  }
  const { codes, hashes } = generateRecoveryCodes();
  u.totp.recovery = hashes;
  save();
  res.json({ recoveryCodes: codes });
});

// --- Activer la double authentification plus tard ---
account.get('/api/account/totp/setup', async (req, res) => {
  if (req.user.totp.enabled) return res.status(400).json({ error: 'La double authentification est déjà activée.' });
  res.json(await totpSetupPayload(req.session, req.user));
});

account.post('/api/account/totp/enable', (req, res) => {
  const u = req.user;
  if (u.totp.enabled) return res.status(400).json({ error: 'La double authentification est déjà activée.' });
  if (!rateLimit(`totp-en:${u.id}`, 10, 15 * 60_000)) return res.status(429).json({ error: 'Trop de tentatives. Réessaie plus tard.' });
  const secret = req.session.data.totpSecret;
  if (!secret) return res.status(400).json({ error: 'Recharge la page pour générer un nouveau QR code.' });
  const step = verifyCode(secret, req.body?.code);
  if (step === null) return res.status(400).json({ error: "Code incorrect. Vérifie que l'heure de ton téléphone est à jour.", field: 'code' });
  const { codes, hashes } = generateRecoveryCodes();
  u.totp = { enabled: true, secret, lastStep: step, recovery: hashes, enabledAt: Date.now() };
  updateSessionData(req.session, { totpSecret: null });
  save();
  res.json({ user: publicUser(u), recoveryCodes: codes });
});

account.post('/api/account/totp/disable', async (req, res) => {
  const u = req.user;
  if (!u.totp.enabled) return res.status(400).json({ error: "La double authentification n'est pas activée." });
  if (!rateLimit(`totp-dis:${u.id}`, 6, 15 * 60_000)) return res.status(429).json({ error: 'Trop de tentatives. Réessaie plus tard.' });
  if (!(await verifyPassword(String(req.body?.password || ''), u.passwordHash))) {
    return res.status(400).json({ error: 'Mot de passe incorrect.', field: 'password' });
  }
  if (!checkSecondFactor(u, req.body?.code)) return res.status(400).json({ error: 'Code incorrect.', field: 'code' });
  u.totp = { enabled: false, secret: null, lastStep: -1, recovery: [] };
  save();
  res.json({ user: publicUser(u) });
});

// --- Sessions ---
account.get('/api/account/sessions', (req, res) => {
  const list = db.sessions
    .filter((s) => s.userId === req.user.id && s.stage === 'full')
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .map((s) => ({
      id: s.id, userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt, lastSeen: s.lastSeen,
      current: s.id === req.session.id,
    }));
  res.json({ sessions: list });
});

account.delete('/api/account/sessions/:id', (req, res) => {
  const n = removeSessions((s) => s.userId === req.user.id && s.id === req.params.id);
  if (req.params.id === req.session.id) destroyCurrent(req, res);
  res.json({ ok: n > 0 });
});

account.post('/api/account/sessions/revoke-all', (req, res) => {
  const n = removeSessions((s) => s.userId === req.user.id);
  destroyCurrent(req, res);
  res.json({ ok: true, closedSessions: n });
});

// --- PC appairés : l'agent Windows arrive en phase 3/4, la liste est donc vide pour l'instant. ---
account.get('/api/account/machines', (req, res) => {
  const machines = (req.user.machines || []).map((m) => ({ ...m, token: undefined }));
  res.json({ machines });
});

// --- Téléchargements : seuls les fichiers réellement présents dans server/downloads sont proposés. ---
const sumCache = new Map();
function fileInfo(name) {
  const full = path.join(config.downloadsDir, name);
  const stat = fs.statSync(full);
  const key = `${name}:${stat.size}:${stat.mtimeMs}`;
  if (!sumCache.has(key)) sumCache.set(key, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
  return { name, size: stat.size, updatedAt: stat.mtimeMs, sha256: sumCache.get(key) };
}

account.get('/api/account/downloads', (_req, res) => {
  let files = [];
  try {
    files = fs.readdirSync(config.downloadsDir)
      .filter((f) => /\.(exe|msi|zip)$/i.test(f))
      .map(fileInfo);
  } catch { /* dossier absent */ }
  res.json({ files });
});

account.get('/api/account/downloads/:name', (req, res) => {
  const name = path.basename(req.params.name);
  const full = path.join(config.downloadsDir, name);
  if (!/\.(exe|msi|zip)$/i.test(name) || !fs.existsSync(full)) return res.status(404).json({ error: 'Fichier introuvable.' });
  res.download(full, name);
});
