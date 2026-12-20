// Stockage des données MySleep (comptes, sessions, PC, abonnements…).
//
// Deux modes, choisis automatiquement :
// - DATABASE_URL défini (ex. Postgres gratuit chez Neon) : les données sont gardées dans la base.
//   Indispensable sur un hébergement dont le disque est effacé à chaque redémarrage (Render gratuit).
// - sinon : fichier JSON (data/db.json), parfait sur ton PC ou avec un disque persistant.
//
// Dans les deux cas, toutes les données sont en mémoire et enregistrées peu après chaque changement.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const empty = () => ({ users: [], sessions: [], pending: [] });
const file = path.join(config.dataDir, 'db.json');
const databaseUrl = process.env.DATABASE_URL || '';

/** Fichier JSON : écriture dans un fichier temporaire puis renommage (jamais à moitié écrit). */
const fileStore = {
  name: `fichier ${file}`,
  async load() {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw new Error(`Impossible de lire ${file} : ${err.message}`);
    }
  },
  async write(json) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    fs.renameSync(tmp, file);
  },
};

/** Postgres : une seule ligne qui contient tout le document (simple et suffisant pour MySleep). */
async function postgresStore() {
  const { default: pg } = await import('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(databaseUrl);
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 2,
    // Les bases hébergées (Neon, Render…) exigent une connexion chiffrée.
    ssl: local ? false : { rejectUnauthorized: true },
  });
  await pool.query(`CREATE TABLE IF NOT EXISTS mysleep_state (
    id integer PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  return {
    name: `base Postgres ${new URL(databaseUrl).hostname}`,
    async load() {
      const r = await pool.query('SELECT data FROM mysleep_state WHERE id = 1');
      return r.rows[0]?.data ?? null;
    },
    async write(json) {
      await pool.query(
        `INSERT INTO mysleep_state (id, data, updated_at) VALUES (1, $1::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [json],
      );
    },
    close: () => pool.end(),
  };
}

const store = databaseUrl ? await postgresStore() : fileStore;
let loaded = await store.load();
let migrated = false;

// Première utilisation de la base : on reprend le fichier local s'il existe (migration).
if (!loaded && store !== fileStore) {
  loaded = await fileStore.load();
  if (loaded) { migrated = true; console.log(`  Données reprises de ${file} vers la base.`); }
}

export const db = { ...empty(), ...(loaded || {}) };
export const storageName = store.name;

// --- Enregistrement : regroupé, une écriture à la fois, jamais perdu ---
const DELAY = store === fileStore ? 50 : 400; // la base est distante : on regroupe davantage
let timer = null;
let dirty = false;
let writing = Promise.resolve();

function writeNow() {
  timer = null;
  if (!dirty) return writing;
  dirty = false;
  const json = JSON.stringify(db);
  writing = writing
    .then(() => store.write(json))
    .catch((err) => {
      console.error(`Enregistrement impossible (${store.name}) : ${err.message}`);
      dirty = true; // on réessaie un peu plus tard
      if (!timer) timer = setTimeout(writeNow, 5000);
    });
  return writing;
}

export function save() {
  dirty = true;
  if (!timer) timer = setTimeout(writeNow, DELAY);
}

if (migrated) save();

/** Écrit tout de suite ce qui est en attente (à l'arrêt du serveur). */
export async function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  await writeNow();
  await writing;
}

// Arrêt demandé (Ctrl+C, redéploiement) : on enregistre avant de quitter.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await flush().catch(() => {});
    await store.close?.().catch(() => {});
    process.exit(0);
  });
}
// Filet de sécurité pour le fichier (écriture synchrone possible à la sortie).
process.on('exit', () => {
  if (dirty && store === fileStore) {
    try { fs.mkdirSync(config.dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(db), { mode: 0o600 }); } catch { /* rien */ }
  }
});

// --- Aides utilisateurs ---
export const findUserById = (id) => db.users.find((u) => u.id === id);
export const findUserByEmail = (email) => db.users.find((u) => u.email === email);
export const findUserByUsername = (name) =>
  db.users.find((u) => u.username.toLowerCase() === String(name).toLowerCase());
export const findUserByGoogleId = (gid) => db.users.find((u) => u.googleId === gid);
