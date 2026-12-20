// Tableau de bord : PC reliés au compte (état fourni uniquement par l'agent).
import { get } from './api.js';
import { handleAuthError, initAppShell, initPublicShell, toast, formatDate } from './ui.js';
import { setLoading, reveal } from './fx.js';
import { pixelSvg } from './pixel.js';

const $ = (s) => document.querySelector(s);

// Textes officiels des états (cahier des charges). Aucun état n'est inventé côté navigateur.
const STATES = {
  online:      { label: 'EN LIGNE',          button: 'SE CONNECTER',       enabled: true },
  offline:     { label: 'HORS LIGNE',        button: 'ALLUMER MON PC',     enabled: 'wake' },
  sleeping:    { label: 'EN VEILLE',         button: 'ALLUMER MON PC',     enabled: 'wake' },
  waking:      { label: 'RÉVEIL EN COURS',   button: 'DÉMARRAGE EN COURS', enabled: false },
  connecting:  { label: 'CONNEXION EN COURS', button: 'CONNEXION EN COURS', enabled: false },
  unavailable: { label: 'NON DISPONIBLE',    button: 'PC INACCESSIBLE',    enabled: false },
};

function greeting() {
  const h = new Date().getHours();
  if (h < 6) return 'Encore debout';
  if (h < 12) return 'Bien dormi';
  if (h < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

function renderMachine(m) {
  const st = STATES[m.state] || STATES.unavailable;
  const canWake = st.enabled === 'wake' && m.wake?.possible === true;
  const enabled = st.enabled === true || canWake;
  const button = st.enabled === 'wake' && !canWake ? 'PC INACCESSIBLE' : st.button;
  const li = document.createElement('li');
  li.className = 'panel machine';
  li.innerHTML = `
    <span>${pixelSvg('pc', { accent: m.state === 'online' ? 'menthe' : 'reve', size: 72 })}</span>
    <div>
      <h2></h2>
      <p class="machine-state"></p>
      <p class="hint"></p>
    </div>
    <button class="btn btn--big" type="button" ${enabled ? '' : 'disabled'}></button>`;
  li.querySelector('h2').textContent = m.name;
  li.querySelector('.machine-state').textContent = st.label;
  li.querySelector('.hint').textContent = m.lastSeen ? `Dernière activité : ${formatDate(m.lastSeen)}` : 'Jamais vu en ligne';
  li.querySelector('button').textContent = button;
  return li;
}

async function main() {
  initPublicShell();
  const kv = $('#account-kv');
  const machines = $('#machines');
  setLoading(kv);
  setLoading(machines);
  let user;
  try { user = await initAppShell(); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  $('#greeting').textContent = `${greeting()}, ${user.profile.displayName}`;
  $('#acc-username').textContent = user.username;
  $('#acc-email').textContent = user.email;
  $('#acc-totp').textContent = user.totpEnabled ? 'Activée' : 'Désactivée';
  $('#acc-recovery').textContent = user.totpEnabled
    ? `${user.recoveryLeft} code${user.recoveryLeft > 1 ? 's' : ''} restant${user.recoveryLeft > 1 ? 's' : ''}`
    : '—';
  $('#totp-banner').hidden = user.totpEnabled;
  reveal(kv);

  const flash = sessionStorage.getItem('ms-flash');
  if (flash) { sessionStorage.removeItem('ms-flash'); toast(flash); }

  try {
    const { machines: list } = await get('/api/account/machines');
    $('#no-machine').hidden = list.length > 0;
    const ul = $('#machine-list');
    ul.hidden = list.length === 0;
    ul.replaceChildren(...list.map(renderMachine));
    reveal(machines);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message, 'error');
  }
}

main();
