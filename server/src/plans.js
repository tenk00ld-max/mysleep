// Offres MySleep : Gratuit et Premium, avec les limites de chacune.
// Les limites de streaming (résolution, FPS, durée) seront appliquées par l'agent
// quand le bureau à distance existera ; le nombre de PC et les bonus de profil
// sont appliqués dès maintenant.
import { config } from './config.js';

export const PLAN_LIMITS = {
  free: {
    machines: 1,
    maxResolution: '1080p',
    maxFps: 30,
    sessionHours: 2,
    historyDays: 7,
    scheduledWake: false,
    fileTransfer: false,
    priorityRelay: false,
  },
  premium: {
    machines: 5,
    maxResolution: '4K',
    maxFps: 120,
    sessionHours: null,
    historyDays: 365,
    scheduledWake: true,
    fileTransfer: true,
    priorityRelay: true,
  },
};

// Les trois façons de payer Premium. Les prix réels sont configurés dans Stripe ;
// ces montants servent uniquement à l'affichage.
export const OFFERS = [
  { id: 'monthly', label: 'Mensuel', amount: 5.99, per: 'mois', billed: 'Sans engagement, résiliable à tout moment.', priceEnv: 'STRIPE_PRICE_MONTHLY' },
  { id: 'commit', label: 'Engagement 1 an', amount: 3.99, per: 'mois', billed: 'Payé chaque mois, engagement de 12 mois (47,88 € au total).', priceEnv: 'STRIPE_PRICE_COMMIT', commitMonths: 12 },
  { id: 'yearly', label: 'Annuel', amount: 34.99, per: 'an', billed: 'Payé en une fois, soit 2,92 € par mois.', priceEnv: 'STRIPE_PRICE_YEARLY' },
];

// Bonus de profil réservés à Premium
export const PREMIUM_AVATARS = ['couronne', 'mouton-dore'];
export const PREMIUM_ACCENTS = ['or'];

const grantedEmails = () =>
  (process.env.PREMIUM_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/** Premium si un abonnement Stripe est actif, ou si l'adresse est offerte par le propriétaire du site. */
export function isPremium(user) {
  if (grantedEmails().includes(user.email)) return true;
  const sub = user.subscription;
  if (!sub) return false;
  if (['active', 'trialing'].includes(sub.status)) return true;
  // Paiement en retard : 7 jours de grâce
  return sub.status === 'past_due' && Date.now() < (sub.currentPeriodEnd || 0) + 7 * 86400_000;
}

export function planOf(user) {
  const premium = isPremium(user);
  const sub = user.subscription;
  return {
    id: premium ? 'premium' : 'free',
    limits: PLAN_LIMITS[premium ? 'premium' : 'free'],
    granted: premium && grantedEmails().includes(user.email),
    offer: sub?.offer || null,
    status: sub?.status || null,
    currentPeriodEnd: sub?.currentPeriodEnd || null,
    cancelAt: sub?.cancelAt || null,
    commitmentEnd: sub?.commitmentEnd || null,
  };
}

export const billingEnabled = () => Boolean(process.env.STRIPE_SECRET_KEY && OFFERS.every((o) => process.env[o.priceEnv]));
export const publicUrl = () => config.publicUrl;
