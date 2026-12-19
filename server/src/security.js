// Fonctions de sécurité : hachage des mots de passe, jetons, limitation de tentatives.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

// scrypt (fonction lente, résistante aux cartes graphiques), paramètres recommandés par l'OWASP.
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64 };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2,
  });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const [algo, N, r, p, saltB64, hashB64] = String(stored).split('$');
  if (algo !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: 128 * Number(N) * Number(r) * 2,
  });
  return crypto.timingSafeEqual(actual, expected);
}

// Hachage factice utilisé quand l'utilisateur n'existe pas, pour que la réponse
// prenne le même temps (on ne révèle pas si le compte existe).
let dummyHash = null;
export async function burnPasswordTime(password) {
  dummyHash ??= await hashPassword('mysleep-dummy-password');
  await verifyPassword(password, dummyHash);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const randomId = () => crypto.randomUUID();

export function randomDigits(length = 6) {
  let out = '';
  for (let i = 0; i < length; i++) out += crypto.randomInt(0, 10);
  return out;
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// --- Règles de mot de passe ---
const COMMON = new Set([
  'motdepasse', 'password', 'azertyuiop', 'qwertyuiop', '1234567890', '0123456789',
  'motdepasse1', 'password123', 'azerty1234', 'iloveyou12', 'soleil1234', 'football12',
]);

export function passwordProblem(password, { email = '', username = '' } = {}) {
  if (typeof password !== 'string' || password.length < 10) return 'Le mot de passe doit contenir au moins 10 caractères.';
  if (password.length > 200) return 'Le mot de passe est trop long (200 caractères maximum).';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'Ce mot de passe est trop courant. Choisis-en un autre.';
  if (/^(.)\1+$/.test(password)) return 'Le mot de passe ne peut pas répéter un seul caractère.';
  if (username && lower.includes(username.toLowerCase())) return 'Le mot de passe ne doit pas contenir ton pseudo.';
  const local = email.split('@')[0];
  if (local.length >= 4 && lower.includes(local.toLowerCase())) return "Le mot de passe ne doit pas contenir ton adresse e-mail.";
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(password)).length;
  if (kinds < 3 && password.length < 16) {
    return 'Mélange au moins 3 types : minuscules, majuscules, chiffres, symboles (ou 16 caractères minimum).';
  }
  return null;
}

// --- Limitation de tentatives (en mémoire) ---
const buckets = new Map();

/** Renvoie true si l'action est autorisée, false si la limite est atteinte. */
export function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= max;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
}, 60_000).unref();
