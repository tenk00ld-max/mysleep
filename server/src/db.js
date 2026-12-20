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
  // L'adresse copiée depuis Neon finit par « ?sslmode=require&channel_binding=require » :
  // on applique nous-mêmes un chiffrement vérifié (certificat contrôlé) et la liaison de canal.
  const url = new URL(databaseUrl);
  const channelBinding = url.searchParams.get('channel_binding') === 'require';
  for (const k of ['sslmode', 'channel_binding', 'uselibpqcompat']) url.searchParams.delete(k);
  const pool = new pg.Pool({
    connectionString: url.toString(),
    enableChannelBinding: channelBinding,
    max: 2,
    // Les bases hébergées (Neon, Render…) exigent une connexion chiffrée.
    ssl: local ? false : { rejectUnauthorized: true },
    // Neon gratuit se met en pause après 5 min sans requête : on ne garde pas de connexion ouverte
    // pour rien (elle serait coupée de toute façon) et on laisse le temps à la base de se réveiller.
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
  });
  // Une connexion inactive coupée par la base ne doit jamais arrêter le serveur.
  pool.on('error', (err) => console.error(`Base Postgres : connexion perdue (${err.message}), elle sera rouverte.`));
  // Au démarrage la base peut être en pause : quelques essais avant d'abandonner.
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS mysleep_state (
        id integer PRIMARY KEY,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      break;
    } catch (err) {
      if (attempt >= 6) throw new Error(`Base Postgres injoignable : ${err.message}`);
      console.error(`Base Postgres pas encore prête (${err.message}), nouvel essai dans ${attempt * 3} s…`);
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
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
// Changements sans importance (« vu pour la dernière fois », session prolongée…) : regroupés
// beaucoup plus longtemps. Avec Neon gratuit c'est indispensable : une écriture toutes les
// 30 s (battement de cœur de l'agent) empêcherait la base de se mettre en pause et épuiserait
// le quota mensuel gratuit. Ils sont quand même écrits à l'arrêt du serveur.
const LIGHT_DELAY = store === fileStore ? 10_000 : 30 * 60_000;
let timer = null;
let lightTimer = null;
let dirty = false;
let writing = Promise.resolve();

function writeNow() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (lightTimer) { clearTimeout(lightTimer); lightTimer = null; }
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

/** Changement important (compte, PC relié, abonnement…) : enregistré presque tout de suite. */
export function save() {
  dirty = true;
  if (!timer) timer = setTimeout(writeNow, DELAY);
}

/** Changement mineur : enregistré avec le prochain changement important, ou au plus tard après LIGHT_DELAY. */
export function touch() {
  dirty = true;
  if (!timer && !lightTimer) { lightTimer = setTimeout(writeNow, LIGHT_DELAY); lightTimer.unref(); }
}

if (migrated) save();

/** Écrit tout de suite ce qui est en attente (à l'arrêt du serveur). */
export async function flush() {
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
