// Point d'entrée du serveur MySleep.
import express from 'express';
import path from 'node:path';
import { config, googleEnabled, mailMethod } from './config.js';
import { loadSession } from './sessions.js';
import { storageName } from './db.js';
import { billingEnabled } from './plans.js';
import { attachLive } from './live.js';
import { auth } from './routes/auth.js';
import { account } from './routes/account.js';
import { agent } from './routes/agent.js';
import { billing, stripeWebhook } from './routes/billing.js';
import { connections } from './connections.js';

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

// En-têtes de sécurité : la page ne peut charger que ses propres scripts.
app.use((_req, res, next) => {
  res.set({
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      // En test (http, ex. StackBlitz), l'aperçu affiche le site dans un cadre : on l'autorise.
      config.secureCookies ? "frame-ancestors 'none'" : '',
      "base-uri 'self'",
      "form-action 'self' https://accounts.google.com",
    ].filter(Boolean).join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (config.secureCookies) {
    res.set('Strict-Transport-Security', 'max-age=31536000');
    res.set('X-Frame-Options', 'DENY');
  }
  next();
});

// Stripe signe le corps brut de la requête : cette route passe avant la lecture JSON.
app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) =>
  Promise.resolve(stripeWebhook(req, res)).catch(next));

// 100 Ko : de quoi envoyer une photo de profil déjà réduite à 128 × 128.
app.use(express.json({ limit: '100kb' }));

// Protection CSRF : toute requête qui modifie quelque chose doit venir de notre propre site.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // L'agent Windows n'a pas de cookie : il s'identifie avec son propre jeton secret.
  if (req.path.startsWith('/agent/')) {
    return req.is('application/json') ? next() : res.status(415).json({ error: 'Format attendu : JSON.' });
  }
  const origin = req.headers.origin;
  let ok = false;
  try { ok = Boolean(origin) && new URL(origin).host === req.headers.host; } catch { ok = false; }
  if (!ok) return res.status(403).json({ error: 'Requête refusée (origine inconnue).' });
  if (!req.is('application/json')) return res.status(415).json({ error: 'Format attendu : JSON.' });
  next();
});

app.use(loadSession);
app.use(auth);
app.use(agent);
app.use(account);
app.use(billing);
app.use(connections);

// Pages de l'espace connecté : accessibles seulement avec une session complète.
app.use('/app', (req, res, next) => {
  if (req.session?.stage === 'full') {
    res.set('Cache-Control', 'no-store');
    return next();
  }
  res.redirect('/login.html');
});

// Un navigateur déjà connecté n'a rien à faire sur les pages de connexion.
app.get(['/login.html', '/signup.html'], (req, res, next) => {
  if (req.session?.stage === 'full') return res.redirect('/app/dashboard.html');
  next();
});

app.use(express.static(config.webRoot, { extensions: ['html'] }));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Adresse API inconnue.' }));
app.use((_req, res) => res.status(404).sendFile(path.join(config.webRoot, '404.html')));

// Erreur inattendue : on ne montre jamais les détails techniques au navigateur.
app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requête mal formée.' });
  console.error('[MySleep] Erreur :', err);
  res.status(500).json({ error: 'Erreur interne du serveur. Réessaie dans un instant.' });
});

const server = app.listen(config.port, () => {
  console.log(`\n  MySleep est lancé : ${config.publicUrl}`);
  console.log(`  Connexion Google : ${googleEnabled() ? 'activée' : 'désactivée (GOOGLE_CLIENT_ID manquant)'}`);
  const stripeMode = (process.env.STRIPE_SECRET_KEY || '').startsWith('sk_live_') ? 'RÉEL' : 'test';
  console.log(`  Paiement Premium : ${billingEnabled() ? `activé (Stripe, mode ${stripeMode})` : 'désactivé (clés Stripe manquantes)'}`);
  console.log(`  Données          : ${storageName}`);
  console.log(`  Envoi d'e-mails  : ${mailMethod() ? `activé (${mailMethod()})` : 'désactivé (les codes s’affichent ici)'}\n`);
});

// Canal temps réel : agent ↔ serveur ↔ navigateur (WebSocket)
attachLive(server);
