// Configuration de MySleep, lue depuis les variables d'environnement (fichier .env).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  session: {
    pendingMinutes: 20,        // étapes d'inscription / code A2F
    idleHours: 4,              // déconnexion après 4 h sans activité
    absoluteHours: 24,         // une session dure au plus 24 h
  },
};

export const googleEnabled = () => Boolean(config.google.clientId && config.google.clientSecret);
export const mailEnabled = () => Boolean(config.smtp.host);
