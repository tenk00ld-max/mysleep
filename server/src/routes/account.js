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
import { planOf, isPremium, PREMIUM_AVATARS, PREMIUM_ACCENTS } from '../plans.js';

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
  plan: planOf(u),
  alerts: { connections: u.alerts?.connections !== false },
});

account.get('/api/account/me', (req, res) => {
  res.json({
    user: publicUser(req.user),
    options: {
      avatars: [...AVATARS, ...PREMIUM_AVATARS],
      accents: [...ACCENTS, ...PREMIUM_ACCENTS],
      premiumAvatars: PREMIUM_AVATARS,
      premiumAccents: PREMIUM_ACCENTS,
      statuses: STATUSES,
    },
  });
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
    if (PREMIUM_AVATARS.includes(b.avatar)) {
      if (!isPremium(u)) return res.status(403).json({ error: 'Cet avatar est réservé à Premium.', code: 'premium' });
    } else if (!AVATARS.includes(b.avatar)) return res.status(400).json({ error: 'Avatar inconnu.' });
    p.avatar = b.avatar;
    if (b.useImage === undefined) p.useImage = false;
  }
  if (b.accent !== undefined) {
    if (PREMIUM_ACCENTS.includes(b.accent)) {
      if (!isPremium(u)) return res.status(403).json({ error: 'Cette couleur est réservée à Premium.', code: 'premium' });
    } else if (!ACCENTS.includes(b.accent)) return res.status(400).json({ error: 'Couleur inconnue.' });
    p.accent = b.accent;
  }
  if (b.useImage !== undefined) p.useImage = Boolean(b.useImage) && Boolean(p.image);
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
  if (b.alertConnections !== undefined) u.alerts = { ...(u.alerts || {}), connections: Boolean(b.alertConnections) };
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
      remember: Boolean(s.remember), expiresAt: s.expiresAt,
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

// --- Photo de profil importée ---
// Le navigateur la recadre en 128 × 128 avant l'envoi ; on vérifie quand même tout ici.
const IMAGE_MAX_BYTES = 60 * 1024;
const MAGIC = {
  png: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpeg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

account.put('/api/account/avatar-image', (req, res) => {
  const u = req.user;
  if (!rateLimit(`img:${u.id}`, 20, 60 * 60_000)) return res.status(429).json({ error: 'Trop d’envois. Réessaie plus tard.' });
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image || ''));
  if (!m) return res.status(400).json({ error: 'Image non reconnue : PNG, JPEG ou WebP uniquement.' });
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > IMAGE_MAX_BYTES) return res.status(400).json({ error: 'Image trop lourde (60 Ko au maximum après recadrage).' });
  if (!MAGIC[m[1]](bytes)) return res.status(400).json({ error: 'Le contenu du fichier ne correspond pas à une image.' });
  u.profile = { ...u.profile, image: `data:image/${m[1]};base64,${bytes.toString('base64')}`, useImage: true };
  save();
  res.json({ user: publicUser(u) });
});

account.delete('/api/account/avatar-image', (req, res) => {
  const u = req.user;
  const { image, ...rest } = u.profile;
  u.profile = { ...rest, useImage: false };
  save();
  res.json({ user: publicUser(u) });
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

// L'agent est compilé par GitHub Actions et publié dans les « Releases » du dépôt.
// On vérifie qu'il existe vraiment avant de proposer le lien (résultat gardé 10 minutes).
const AGENT_URL = process.env.AGENT_DOWNLOAD_URL || 'https://github.com/tenk00ld-max/mysleep/releases/latest/download/MySleepAgent.exe';
const SETUP_URL = process.env.SETUP_DOWNLOAD_URL || AGENT_URL.replace(/[^/]+$/, 'MySleepSetup.exe');
const releaseCache = new Map(); // url → { at, ok }
async function exists(url) {
  const c = releaseCache.get(url);
  if (c && Date.now() - c.at < 10 * 60_000) return c.ok;
  let ok = false;
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(4000) });
    ok = r.status === 200 || (r.status >= 300 && r.status < 400);
  } catch { ok = false; }
  releaseCache.set(url, { at: Date.now(), ok });
  return ok;
}

// L'application Android est publiée dans une release à part (tag « android-… »), jamais marquée « latest » :
// « latest » reste celle de Windows, que l'agent utilise pour ses mises à jour automatiques.
const REPO = process.env.GITHUB_REPOSITORY || 'tenk00ld-max/mysleep';
let androidCache = { at: 0, value: null };
export async function latestAndroid() {
  if (Date.now() - androidCache.at < 10 * 60_000) return androidCache.value;
  let value = androidCache.value; // en cas d'échec de GitHub, on garde la dernière réponse connue
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MySleep-server' },
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      const list = await r.json();
      const rel = list.find((x) => !x.draft && String(x.tag_name).startsWith('android-') && x.assets?.some((a) => a.name.endsWith('.apk')));
      const apk = rel?.assets.find((a) => a.name.endsWith('.apk'));
      value = apk ? {
        url: apk.browser_download_url, name: apk.name, size: apk.size,
        version: (rel.name.match(/\d+\.\d+\.\d+/) || [null])[0], publishedAt: rel.published_at,
      } : null;
    }
  } catch { /* GitHub injoignable : on garde l'ancienne valeur */ }
  androidCache = { at: Date.now(), value };
  return value;
}

account.get('/download/android', async (_req, res) => {
  const apk = await latestAndroid();
  if (!apk) return res.status(404).type('text').send("L'application Android n'est pas encore publiée. Réessaie dans quelques minutes.");
  res.redirect(302, apk.url);
});

account.get('/api/account/downloads', async (_req, res) => {
  const [agentOk, setupOk, android] = await Promise.all([exists(AGENT_URL), exists(SETUP_URL), latestAndroid()]);
  const release = agentOk ? { url: AGENT_URL, name: path.basename(new URL(AGENT_URL).pathname) } : null;
  const installer = setupOk ? { url: SETUP_URL, name: path.basename(new URL(SETUP_URL).pathname) } : null;
  let files = [];
  try {
    files = fs.readdirSync(config.downloadsDir)
      .filter((f) => /\.(exe|msi|zip)$/i.test(f))
      .map(fileInfo);
  } catch { /* dossier absent */ }
  res.json({ files, release, installer, android: android ? { ...android, url: '/download/android' } : null });
});

account.get('/api/account/downloads/:name', (req, res) => {
  const name = path.basename(req.params.name);
  const full = path.join(config.downloadsDir, name);
  if (!/\.(exe|msi|zip)$/i.test(name) || !fs.existsSync(full)) return res.status(404).json({ error: 'Fichier introuvable.' });
  res.download(full, name);
});
