// Stockage simple dans un fichier JSON (data/db.json).
// Suffisant pour un usage personnel ; remplaçable par une vraie base plus tard.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const file = path.join(config.dataDir, 'db.json');
const empty = () => ({ users: [], sessions: [], pending: [] });

function load() {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    if (err.code === 'ENOENT') return empty();
    throw new Error(`Impossible de lire ${file} : ${err.message}`);
  }
}

export const db = load();

let timer = null;
function writeNow() {
  timer = null;
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  // Écriture dans un fichier temporaire puis renommage : pas de fichier à moitié écrit.
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function save() {
  if (!timer) timer = setTimeout(writeNow, 50);
}

export function flush() {
  if (timer) { clearTimeout(timer); writeNow(); }
}

process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });

// --- Aides utilisateurs ---
export const findUserById = (id) => db.users.find((u) => u.id === id);
export const findUserByEmail = (email) => db.users.find((u) => u.email === email);
export const findUserByUsername = (name) =>
  db.users.find((u) => u.username.toLowerCase() === String(name).toLowerCase());
export const findUserByGoogleId = (gid) => db.users.find((u) => u.googleId === gid);
