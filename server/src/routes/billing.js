// Abonnement Premium avec Stripe (paiement par carte hébergé par Stripe :
// MySleep ne voit jamais les numéros de carte).
// Sans les clés Stripe dans .env, la page Premium s'affiche mais le paiement reste désactivé.
import { Router } from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, save, findUserById } from '../db.js';
import { requireAuth } from '../sessions.js';
import { OFFERS, PLAN_LIMITS, billingEnabled, planOf } from '../plans.js';

export const billing = Router();

/** Encode un objet en paramètres de formulaire à la manière de Stripe (a[b][c]=...). */
function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(path, params, method = 'POST') {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: method === 'GET' ? undefined : form(params || {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `Stripe ${res.status}`);
  return data;
}

const notConfigured = (res) =>
  res.status(503).json({ error: "Le paiement n'est pas encore activé sur ce site. Reviens bientôt !", code: 'billing_off' });

// --- Infos publiques pour la page Premium ---
billing.get('/api/billing/config', (_req, res) => {
  res.json({
    enabled: billingEnabled(),
    // Clé de test Stripe : aucun vrai paiement (la page l'affiche clairement).
    testMode: billingEnabled() && !String(process.env.STRIPE_SECRET_KEY).startsWith('sk_live_'),
    offers: OFFERS.map(({ priceEnv, ...o }) => o),
    limits: PLAN_LIMITS,
  });
});

// --- Démarrer un paiement ---
billing.post('/api/billing/checkout', requireAuth, async (req, res) => {
  if (!billingEnabled()) return notConfigured(res);
  const user = findUserById(req.session.userId);
  const offer = OFFERS.find((o) => o.id === req.body?.offer);
  if (!user || !offer) return res.status(400).json({ error: 'Offre inconnue.' });
  if (planOf(user).id === 'premium' && user.subscription) {
    return res.status(400).json({ error: 'Tu es déjà Premium. Gère ton abonnement depuis ton profil.' });
  }
  const session = await stripe('checkout/sessions', {
    mode: 'subscription',
    locale: 'fr',
    client_reference_id: user.id,
    ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: user.email }),
    line_items: { 0: { price: process.env[offer.priceEnv], quantity: 1 } },
    allow_promotion_codes: true,
    subscription_data: { metadata: { userId: user.id, offer: offer.id } },
    // {CHECKOUT_SESSION_ID} est remplacé par Stripe : au retour, MySleep vérifie le paiement lui-même.
    success_url: `${config.publicUrl}/app/profile.html?premium=merci&session_id={CHECKOUT_SESSION_ID}#abonnement`,
    cancel_url: `${config.publicUrl}/premium.html?annule=1`,
  });
  res.json({ url: session.url });
});

// --- Résilier / reprendre ---
billing.post('/api/billing/cancel', requireAuth, async (req, res) => {
  if (!billingEnabled()) return notConfigured(res);
  const user = findUserById(req.session.userId);
  const sub = user?.subscription;
  if (!sub?.id) return res.status(400).json({ error: "Tu n'as pas d'abonnement à résilier." });
  // Engagement d'un an : l'abonnement s'arrête à la fin des 12 mois.
  const params = sub.commitmentEnd && Date.now() < sub.commitmentEnd
    ? { cancel_at: Math.floor(sub.commitmentEnd / 1000) }
    : { cancel_at_period_end: true };
  const updated = await stripe(`subscriptions/${sub.id}`, params);
  applySubscription(user, updated);
  res.json({ plan: planOf(user) });
});

billing.post('/api/billing/resume', requireAuth, async (req, res) => {
  if (!billingEnabled()) return notConfigured(res);
  const user = findUserById(req.session.userId);
  const sub = user?.subscription;
  if (!sub?.id) return res.status(400).json({ error: "Tu n'as pas d'abonnement." });
  const updated = await stripe(`subscriptions/${sub.id}`, { cancel_at: '', cancel_at_period_end: false });
  applySubscription(user, updated);
  res.json({ plan: planOf(user) });
});

// --- Vérifier un paiement directement auprès de Stripe ---
// Ne dépend pas du webhook : sert au retour du paiement, et au bouton « Vérifier mon paiement »
// si le webhook n'est pas (ou mal) configuré. Seuls les abonnements créés par CE compte
// MySleep (metadata.userId) sont pris en compte.
const ACTIVE = ['active', 'trialing', 'past_due'];

async function findSubscriptionFor(user, sessionId) {
  if (typeof sessionId === 'string' && /^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) {
    const cs = await stripe(`checkout/sessions/${sessionId}`, null, 'GET');
    if (cs.client_reference_id !== user.id) return null; // paiement d'un autre compte
    if (cs.status !== 'complete' || !cs.subscription) return null;
    const subId = typeof cs.subscription === 'string' ? cs.subscription : cs.subscription.id;
    return stripe(`subscriptions/${subId}`, null, 'GET');
  }
  // Sans numéro de paiement : on cherche les clients Stripe à l'adresse (vérifiée) du compte.
  const customers = user.stripeCustomerId
    ? [{ id: user.stripeCustomerId }]
    : (await stripe(`customers?email=${encodeURIComponent(user.email)}&limit=10`, null, 'GET')).data || [];
  const found = [];
  for (const c of customers) {
    const subs = (await stripe(`subscriptions?customer=${encodeURIComponent(c.id)}&status=all&limit=20`, null, 'GET')).data || [];
    found.push(...subs.filter((s) => s.metadata?.userId === user.id));
  }
  found.sort((a, b) => Number(ACTIVE.includes(b.status)) - Number(ACTIVE.includes(a.status)) || (b.created || 0) - (a.created || 0));
  return found[0] || null;
}

billing.post('/api/billing/sync', requireAuth, async (req, res) => {
  if (!billingEnabled()) return notConfigured(res);
  const user = findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Compte introuvable.' });
  let sub;
  try {
    sub = await findSubscriptionFor(user, req.body?.sessionId);
  } catch (err) {
    console.error(`[MySleep] Vérification Stripe impossible : ${err.message}`);
    return res.status(502).json({ error: 'Stripe ne répond pas. Réessaie dans un instant.' });
  }
  if (!sub) return res.json({ found: false, plan: planOf(user) });
  if (sub.id !== user.subscription?.id || sub.status !== user.subscription?.status) {
    console.log(`[MySleep] Abonnement ${sub.id} (${sub.status}) rattaché à ${user.username} par vérification directe.`);
  }
  applySubscription(user, sub);
  res.json({ found: true, plan: planOf(user) });
});

// --- Factures et moyen de paiement (portail Stripe) ---
billing.post('/api/billing/portal', requireAuth, async (req, res) => {
  if (!billingEnabled()) return notConfigured(res);
  const user = findUserById(req.session.userId);
  if (!user?.stripeCustomerId) return res.status(400).json({ error: "Aucun paiement n'est associé à ton compte." });
  const portal = await stripe('billing_portal/sessions', {
    customer: user.stripeCustomerId,
    return_url: `${config.publicUrl}/app/profile.html#abonnement`,
  });
  res.json({ url: portal.url });
});

// --- Webhook : Stripe prévient MySleep quand un abonnement change ---
function applySubscription(user, sub) {
  const offer = sub.metadata?.offer || user.subscription?.offer || null;
  const start = (sub.start_date || Math.floor(Date.now() / 1000)) * 1000;
  const periodEnd = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
  const commitMonths = OFFERS.find((o) => o.id === offer)?.commitMonths;
  let commitmentEnd = null;
  if (commitMonths) {
    const d = new Date(start);
    d.setMonth(d.getMonth() + commitMonths);
    commitmentEnd = d.getTime();
  }
  user.stripeCustomerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id || user.stripeCustomerId;
  user.subscription = {
    id: sub.id,
    offer,
    status: sub.status,
    currentPeriodEnd: periodEnd ? periodEnd * 1000 : null,
    cancelAt: sub.cancel_at ? sub.cancel_at * 1000 : (sub.cancel_at_period_end && periodEnd ? periodEnd * 1000 : null),
    commitmentEnd,
    updatedAt: Date.now(),
  };
  save();
}

export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k, v]));
  const signatures = String(header || '').split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || !signatures.length) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return signatures.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

/** À monter AVANT express.json() : Stripe signe le corps brut. */
export async function stripeWebhook(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error('[MySleep] Webhook Stripe reçu mais STRIPE_WEBHOOK_SECRET est vide : ajoute-le dans les variables du serveur.');
    return res.status(503).end();
  }
  const raw = req.body instanceof Buffer ? req.body.toString('utf8') : '';
  if (!verifyStripeSignature(raw, req.headers['stripe-signature'], secret)) {
    console.error('[MySleep] Webhook Stripe refusé : signature invalide. STRIPE_WEBHOOK_SECRET ne correspond pas au « secret de signature » du webhook (whsec_…), ou ce n\'est pas le bon mode (test / réel).');
    return res.status(400).send('Signature invalide');
  }
  const event = JSON.parse(raw);
  const obj = event.data?.object || {};
  if (!event.data?.object) {
    console.error(`[MySleep] Webhook Stripe « ${event.type} » sans contenu : choisis le format « Instantané » (snapshot), pas « Léger » (thin).`);
    return res.json({ received: true });
  }
  try {
    if (event.type === 'checkout.session.completed' && obj.mode === 'subscription') {
      const user = findUserById(obj.client_reference_id);
      if (user && obj.subscription) {
        user.stripeCustomerId = obj.customer;
        const sub = await stripe(`subscriptions/${obj.subscription}`, null, 'GET');
        applySubscription(user, sub);
        console.log(`[MySleep] Paiement confirmé par Stripe (webhook) pour ${user.username}.`);
      }
    } else if (event.type.startsWith('customer.subscription.')) {
      const user = findUserById(obj.metadata?.userId) || db.users.find((u) => u.stripeCustomerId === obj.customer);
      const current = user?.subscription;
      // Stripe ne garantit pas l'ordre des événements : on ignore un événement plus ancien que
      // le dernier appliqué, et la fin d'un ancien abonnement ne coupe pas un abonnement plus récent.
      const stale = current?.id === obj.id && current.eventAt && event.created < current.eventAt;
      const otherEnded = current?.id && current.id !== obj.id && ['active', 'trialing'].includes(current.status)
        && !['active', 'trialing'].includes(obj.status);
      if (user && !stale && !otherEnded) {
        applySubscription(user, obj);
        user.subscription.eventAt = event.created;
      }
    }
  } catch (err) {
    console.error('[MySleep] Webhook Stripe :', err.message);
    return res.status(500).end(); // Stripe réessaiera
  }
  res.json({ received: true });
}
