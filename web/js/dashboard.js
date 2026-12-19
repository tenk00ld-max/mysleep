// Tableau de bord : PC reliés au compte (état fourni uniquement par l'agent).
import { get } from './api.js';
import { handleAuthError, initAppShell, toast, formatDate } from './ui.js';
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
  let user;
  try { user = await initAppShell(); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  $('#greeting').textContent = `${greeting()}, ${user.profile.displayName}`;
  $('#acc-username').textContent = user.username;
  $('#acc-email').textContent = user.email;
  $('#acc-totp').textContent = user.totpEnabled ? 'Activée' : 'Désactivée';
  $('#acc-recovery').textContent = `${user.recoveryLeft} code${user.recoveryLeft > 1 ? 's' : ''} restant${user.recoveryLeft > 1 ? 's' : ''}`;

  const flash = sessionStorage.getItem('ms-flash');
  if (flash) { sessionStorage.removeItem('ms-flash'); toast(flash); }

  try {
    const { machines } = await get('/api/account/machines');
    $('#no-machine').hidden = machines.length > 0;
    const list = $('#machine-list');
    list.hidden = machines.length === 0;
    list.replaceChildren(...machines.map(renderMachine));
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message, 'error');
  }
}

main();
