// Page Premium : choix de l'offre puis paiement hébergé par Stripe.
import { get, post } from './api.js';
import { initPublicShell, toast, busy } from './ui.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

async function main() {
  initPublicShell();

  const params = new URLSearchParams(location.search);
  if (params.get('annule')) toast("Paiement annulé : rien n'a été débité.");

  const [config, state] = await Promise.all([
    get('/api/billing/config').catch(() => ({ enabled: false })),
    get('/api/auth/state').catch(() => ({ stage: 'anonymous' })),
  ]);
  const loggedIn = state.stage === 'full';
  $$('[data-guest-only]').forEach((el) => { el.hidden = loggedIn; });
  $$('[data-member-only]').forEach((el) => { el.hidden = !loggedIn; });

  let premium = false;
  if (loggedIn) {
    try {
      const { user } = await get('/api/account/me');
      premium = user.plan?.id === 'premium';
    } catch { /* on reste sur l'affichage invité */ }
  }

  if (premium) {
    $('[data-member-panel]').hidden = false;
    $$('[data-choose]').forEach((b) => { b.disabled = true; });
  } else if (!config.enabled) {
    $('[data-billing-off]').hidden = false;
  }
  if (config.testMode) $('[data-billing-test]').hidden = false;

  // Survol d'une offre : les autres s'effacent un peu.
  const grid = $('[data-offers]');
  grid.addEventListener('pointerover', (e) => {
    const card = e.target.closest('.offer');
    grid.querySelectorAll('.offer').forEach((c) => c.classList.toggle('is-dim', Boolean(card) && c !== card));
  });
  grid.addEventListener('pointerleave', () => grid.querySelectorAll('.offer').forEach((c) => c.classList.remove('is-dim')));

  $$('[data-choose]').forEach((button) => button.addEventListener('click', async () => {
    const offer = button.dataset.choose;
    if (!loggedIn) {
      sessionStorage.setItem('ms-after-signup', '/premium.html#offres');
      location.href = 'signup.html';
      return;
    }
    if (!config.enabled) {
      toast("Le paiement n'est pas encore ouvert. Aucun montant n'a été débité.");
      $('[data-billing-off]').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    try {
      const { url } = await busy(button, 'Ouverture du paiement sécurisé…', () => post('/api/billing/checkout', { offer }));
      location.href = url;
    } catch (err) {
      toast(err.message, 'error');
    }
  }));
}

main();
