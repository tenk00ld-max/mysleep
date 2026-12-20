// Inscription, connexion, Google, double authentification.
import { Router } from 'express';
import QRCode from 'qrcode';
import { config, googleEnabled, mailEnabled } from '../config.js';
import { db, save, findUserByEmail, findUserByUsername, findUserByGoogleId, findUserById } from '../db.js';
import {
  hashPassword, verifyPassword, burnPasswordTime, passwordProblem, rateLimit,
  randomDigits, randomId, randomToken, sha256, safeEqual,
} from '../security.js';
import { generateSecret, verifyCode, otpauthUri } from '../totp.js';
import { sendVerificationCode } from '../mailer.js';
import {
  startSession, advanceSession, destroyCurrent, requireStage, updateSessionData, setCookie, parseCookies,
} from '../sessions.js';

export const auth = Router();

const CODE_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const MAX_TOTP_ATTEMPTS = 5;

const normEmail = (e) => String(e || '').trim().toLowerCase();
const isEmail = (e) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254;
const USERNAME_RE = /^[a-zA-Z0-9_-]{3,20}$/;

function tooMany(res) {
  return res.status(429).json({ error: 'Trop de tentatives. Attends quelques minutes avant de réessayer.' });
}

export function generateRecoveryCodes() {
  const codes = Array.from({ length: 8 }, () => {
    const raw = randomToken(6).replace(/[^a-zA-Z0-9]/g, '').toLowerCase().padEnd(8, '0').slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  return { codes, hashes: codes.map((c) => sha256(c)) };
}

/** Vérifie un code A2F ou un code de secours. Met à jour l'utilisateur si accepté. */
export function checkSecondFactor(user, input) {
  const code = String(input || '').trim().toLowerCase();
  const step = verifyCode(user.totp.secret, code, user.totp.lastStep ?? -1);
  if (step !== null) {
    user.totp.lastStep = step;
    save();
    return 'totp';
  }
  const idx = user.totp.recovery.indexOf(sha256(code));
  if (idx >= 0) {
    user.totp.recovery.splice(idx, 1);
    save();
    return 'recovery';
  }
  return null;
}

// --- Configuration publique ---
auth.get('/api/config', (_req, res) => {
  res.json({ googleEnabled: googleEnabled(), mailEnabled: mailEnabled() });
});

// --- Où en est ce navigateur ? ---
auth.get('/api/auth/state', (req, res) => {
  const s = req.session;
  if (!s) return res.json({ stage: 'anonymous' });
  const pending = s.pendingId ? db.pending.find((p) => p.id === s.pendingId) : null;
  const user = s.userId ? findUserById(s.userId) : null;
  res.json({ stage: s.stage, email: pending?.email || user?.email || null, username: user?.username || null });
});

// --- Étape 1 : adresse e-mail ---
auth.post('/api/auth/email/start', async (req, res) => {
  const email = normEmail(req.body?.email);
  if (!isEmail(email)) return res.status(400).json({ error: "Cette adresse e-mail n'est pas valide." });
  if (!rateLimit(`email:${req.ip}`, 8, 15 * 60_000) || !rateLimit(`email:${email}`, 4, 15 * 60_000)) return tooMany(res);

  if (findUserByEmail(email)) return res.json({ next: 'password', email });

  db.pending = db.pending.filter((p) => p.email !== email);
  const code = randomDigits(6);
  const pending = {
    id: randomId(), email, codeHash: sha256(code), attempts: 0, verified: false, googleId: null,
    expiresAt: Date.now() + CODE_MINUTES * 60_000,
  };
  try {
    await sendVerificationCode(email, code);
  } catch (err) {
    console.error(`[MySleep] E-mail non envoyé à ${email} : ${err.message}`);
    return res.status(502).json({ error: "L'e-mail n'a pas pu être envoyé. Réessaie dans un instant." });
  }
  db.pending.push(pending);
  save();
  res.json({ next: 'code', email, delivered: mailEnabled() });
});

// --- Étape 2 : code reçu par e-mail ---
auth.post('/api/auth/email/verify', (req, res) => {
  const email = normEmail(req.body?.email);
  const code = String(req.body?.code || '').replace(/\s/g, '');
  if (!rateLimit(`verify:${req.ip}`, 20, 15 * 60_000)) return tooMany(res);
  const pending = db.pending.find((p) => p.email === email && p.expiresAt > Date.now());
  if (!pending) return res.status(400).json({ error: 'Ce code a expiré. Demande un nouveau code.', code: 'expired' });

  pending.attempts += 1;
  if (pending.attempts > MAX_CODE_ATTEMPTS) {
    db.pending = db.pending.filter((p) => p !== pending);
    save();
    return res.status(400).json({ error: 'Trop d’essais. Demande un nouveau code.', code: 'expired' });
  }
  if (!safeEqual(sha256(code), pending.codeHash)) {
    save();
    const left = MAX_CODE_ATTEMPTS - pending.attempts;
    return res.status(400).json({ error: `Code incorrect. Encore ${left} essai${left > 1 ? 's' : ''}.` });
  }
  pending.verified = true;
  pending.expiresAt = Date.now() + config.session.pendingMinutes * 60_000;
  save();
  startSession(req, res, { stage: 'profile', pendingId: pending.id });
  res.json({ next: 'profile' });
});

// --- Étape 3 : pseudo + mot de passe ---
auth.post('/api/auth/profile', requireStage('profile'), async (req, res) => {
  const pending = db.pending.find((p) => p.id === req.session.pendingId && p.verified);
  if (!pending) return res.status(400).json({ error: 'Inscription expirée. Recommence avec ton adresse e-mail.', code: 'stage' });

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const confirm = String(req.body?.passwordConfirm || '');

  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Le pseudo fait 3 à 20 caractères : lettres, chiffres, « - » et « _ ».', field: 'username' });
  }
  if (findUserByUsername(username)) return res.status(400).json({ error: 'Ce pseudo est déjà pris.', field: 'username' });
  if (findUserByEmail(pending.email)) return res.status(400).json({ error: 'Un compte existe déjà avec cette adresse.', code: 'stage' });
  const problem = passwordProblem(password, { email: pending.email, username });
  if (problem) return res.status(400).json({ error: problem, field: 'password' });
  if (password !== confirm) return res.status(400).json({ error: 'Les deux mots de passe ne sont pas identiques.', field: 'passwordConfirm' });

  const user = {
    id: randomId(),
    email: pending.email,
    username,
    googleId: pending.googleId || null,
    passwordHash: await hashPassword(password),
    createdAt: Date.now(),
    totp: { enabled: false, secret: null, lastStep: -1, recovery: [] },
    profile: {
      displayName: pending.googleName || username,
      bio: '',
      avatar: 'lune',
      accent: 'lune',
      status: 'Endormi',
    },
  };
  db.users.push(user);
  db.pending = db.pending.filter((p) => p !== pending);
  save();
  advanceSession(req, res, { stage: 'totp-setup', userId: user.id, remember: wantsRemember(req.body?.remember) });
  res.json({ next: 'totp-setup' });
});

// --- Étape 4 : activer la double authentification ---
/** Prépare (ou reprend) une clé A2F gardée dans la session, et renvoie le QR code. */
export async function totpSetupPayload(session, user) {
  let secret = session.data.totpSecret;
  if (!secret) {
    secret = generateSecret();
    updateSessionData(session, { totpSecret: secret });
  }
  const uri = otpauthUri({ secret, account: user.username });
  const qr = await QRCode.toDataURL(uri, {
    margin: 2, scale: 6, color: { dark: '#0d0e1aff', light: '#ffffffff' },
  });
  return { secret: secret.match(/.{1,4}/g).join(' '), uri, qr };
}

auth.get('/api/auth/totp/setup', requireStage('totp-setup'), async (req, res) => {
  const user = findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Compte introuvable.', code: 'stage' });
  res.json(await totpSetupPayload(req.session, user));
});

// La double authentification est facultative : on peut l'activer plus tard depuis le profil.
auth.post('/api/auth/totp/skip', requireStage('totp-setup'), (req, res) => {
  const user = findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Compte introuvable.', code: 'stage' });
  user.totp.skippedAt = Date.now();
  save();
  advanceSession(req, res, { stage: 'full', userId: user.id, data: { totpSecret: null } });
  res.json({ next: 'app' });
});

auth.post('/api/auth/totp/confirm', requireStage('totp-setup'), (req, res) => {
  const user = findUserById(req.session.userId);
  const secret = req.session.data.totpSecret;
  if (!user || !secret) return res.status(400).json({ error: 'Recharge la page pour générer un nouveau QR code.' });
  req.session.attempts += 1;
  if (req.session.attempts > 10) return tooMany(res);

  const step = verifyCode(secret, req.body?.code);
  if (step === null) return res.status(400).json({ error: "Code incorrect. Vérifie que l'heure de ton téléphone est à jour." });

  const { codes, hashes } = generateRecoveryCodes();
  user.totp = { enabled: true, secret, lastStep: step, recovery: hashes, enabledAt: Date.now() };
  save();
  advanceSession(req, res, { stage: 'full', userId: user.id, data: { totpSecret: null } });
  res.json({ next: 'app', recoveryCodes: codes });
});

/** Case « Rester connecté » cochée (formulaire : "on", JSON : true). */
const wantsRemember = (v) => v === true || v === 'on' || v === '1';

// --- Connexion par mot de passe ---
auth.post('/api/auth/login', async (req, res) => {
  const identifier = String(req.body?.identifier || '').trim();
  const password = String(req.body?.password || '');
  const idKey = identifier.toLowerCase();
  if (!rateLimit(`login:${req.ip}`, 20, 15 * 60_000) || !rateLimit(`login:${idKey}`, 8, 15 * 60_000)) return tooMany(res);

  const user = identifier.includes('@') ? findUserByEmail(normEmail(identifier)) : findUserByUsername(identifier);
  const ok = user ? await verifyPassword(password, user.passwordHash) : (await burnPasswordTime(password), false);
  if (!ok) return res.status(400).json({ error: 'Identifiant ou mot de passe incorrect.' });

  const stage = user.totp.enabled ? 'totp' : 'full';
  startSession(req, res, { stage, userId: user.id, remember: wantsRemember(req.body?.remember) });
  res.json({ next: stage === 'totp' ? 'totp' : 'app' });
});

// --- Code A2F à la connexion ---
auth.post('/api/auth/totp/verify', requireStage('totp'), (req, res) => {
  const user = findUserById(req.session.userId);
  if (!user?.totp.enabled) return res.status(400).json({ error: 'Compte introuvable.', code: 'stage' });
  req.session.attempts += 1;
  save();
  if (req.session.attempts > MAX_TOTP_ATTEMPTS) {
    destroyCurrent(req, res);
    return res.status(429).json({ error: 'Trop de codes incorrects. Reconnecte-toi avec ton mot de passe.', code: 'stage' });
  }
  const kind = checkSecondFactor(user, req.body?.code);
  if (!kind) return res.status(400).json({ error: 'Code incorrect ou déjà utilisé.' });
  advanceSession(req, res, { stage: 'full', userId: user.id });
  res.json({ next: 'app', usedRecovery: kind === 'recovery', recoveryLeft: user.totp.recovery.length });
});

// --- Déconnexion ---
auth.post('/api/auth/logout', (req, res) => {
  destroyCurrent(req, res);
  res.json({ ok: true });
});

// --- Connexion avec Google (OAuth 2.0 / OpenID Connect) ---
const redirectUri = () => `${config.publicUrl}/auth/google/callback`;

auth.get('/auth/google', (req, res) => {
  if (!googleEnabled()) return res.redirect('/login.html?error=google_off');
  const state = randomToken(24);
  setCookie(res, 'ms_oauth', state, { maxAgeSec: 600 });
  setCookie(res, 'ms_remember', req.query.remember === '1' ? '1' : '', { maxAgeSec: 600 });
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

auth.get('/auth/google/callback', async (req, res) => {
  const fail = (code) => res.redirect(`/login.html?error=${code}`);
  if (!googleEnabled()) return fail('google_off');
  const expected = parseCookies(req).ms_oauth;
  const remember = parseCookies(req).ms_remember === '1';
  setCookie(res, 'ms_oauth', '', { maxAgeSec: 0 });
  setCookie(res, 'ms_remember', '', { maxAgeSec: 0 });
  if (!expected || !req.query.state || !safeEqual(expected, req.query.state)) return fail('google_state');
  if (!req.query.code) return fail('google_cancel');

  let info;
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(req.query.code),
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: redirectUri(),
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) throw new Error(`token ${tokenRes.status}`);
    const { access_token: accessToken } = await tokenRes.json();
    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!infoRes.ok) throw new Error(`userinfo ${infoRes.status}`);
    info = await infoRes.json();
  } catch (err) {
    console.error('[MySleep] Erreur Google :', err.message);
    return fail('google_error');
  }
  if (!info.sub || !info.email || info.email_verified !== true) return fail('google_unverified');

  const email = normEmail(info.email);
  let user = findUserByGoogleId(info.sub) || findUserByEmail(email);
  if (user) {
    if (!user.googleId) { user.googleId = info.sub; save(); }
    const stage = user.totp.enabled ? 'totp' : 'full';
    startSession(req, res, { stage, userId: user.id, remember });
    return res.redirect(stage === 'totp' ? '/login.html?step=totp' : '/app/dashboard.html');
  }

  // Nouveau compte : l'adresse est déjà vérifiée par Google, on passe au pseudo + mot de passe.
  db.pending = db.pending.filter((p) => p.email !== email);
  const pending = {
    id: randomId(), email, codeHash: null, attempts: 0, verified: true,
    googleId: info.sub, googleName: String(info.name || '').slice(0, 40),
    expiresAt: Date.now() + config.session.pendingMinutes * 60_000,
  };
  db.pending.push(pending);
  save();
  startSession(req, res, { stage: 'profile', pendingId: pending.id });
  res.redirect('/signup.html');
});
