// Configuration de MySleep, lue depuis les variables d'environnement (fichier .env).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Lecture du fichier server/.env s'il existe (sans écraser les variables déjà définies).
try {
  const text = fs.readFileSync(path.join(serverRoot, '.env'), 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch { /* pas de fichier .env : valeurs par défaut */ }
const port = Number(process.env.PORT) || 3000;
// Sur Render, RENDER_EXTERNAL_URL est fourni automatiquement (ex. https://mysleep.onrender.com).
const publicUrl = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');

export const config = {
  port,
  publicUrl,
  // Les cookies "Secure" ne sont envoyés qu'en HTTPS : activés automatiquement en production.
  secureCookies: publicUrl.startsWith('https://'),
  // Derrière un proxy (Nginx, Caddy) en production, pour lire la vraie adresse IP.
  trustProxy: process.env.TRUST_PROXY === '1' || Boolean(process.env.RENDER),
  webRoot: path.resolve(serverRoot, '..', 'web'),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(serverRoot, 'data')),
  downloadsDir: path.join(serverRoot, 'downloads'),
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
  },
  // Envoi par API HTTPS (Brevo, gratuit : 300 e-mails/jour). Obligatoire sur Render gratuit,
  // qui bloque les ports SMTP (25, 465, 587).
  brevo: {
    apiKey: process.env.BREVO_API_KEY || '',
    from: process.env.MAIL_FROM || process.env.SMTP_FROM || '',
  },
  session: {
    pendingMinutes: 20,        // étapes d'inscription / code A2F
    idleHours: 4,              // déconnexion après 4 h sans activité
    absoluteHours: 24,         // une session dure au plus 24 h
    // « Rester connecté » (case à cocher, uniquement si la personne le choisit) :
    rememberIdleDays: 30,      // déconnexion après 30 jours sans venir
    rememberMaxDays: 90,       // et au plus tard 90 jours après la connexion
  },
};

export const googleEnabled = () => Boolean(config.google.clientId && config.google.clientSecret);
export const mailEnabled = () => Boolean((config.brevo.apiKey && config.brevo.from) || config.smtp.host);
export const mailMethod = () => (config.brevo.apiKey && config.brevo.from ? 'Brevo (API HTTPS)' : config.smtp.host ? `SMTP ${config.smtp.host}` : null);
