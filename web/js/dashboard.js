// Tableau de bord : PC reliés au compte (état fourni uniquement par l'agent).
import { get, post, del } from './api.js';
import { busy, handleAuthError, initAppShell, initPublicShell, toast, formatDate } from './ui.js';
import { setLoading, reveal, initHold } from './fx.js';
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

// Le bureau à distance demande une connexion temps réel avec l'agent (agent 0.3 ou plus récent).
const remoteReady = (m) => m.live === true;

function greeting() {
  const h = new Date().getHours();
  if (h < 6) return 'Encore debout';
  if (h < 12) return 'Bien dormi';
  if (h < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

function stateHint(m) {
  if (m.platform === 'android' && m.state !== 'online') {
    return m.lastSeen ? `Plus de nouvelles depuis le ${formatDate(m.lastSeen)} : téléphone éteint, sans Internet, ou app MySleep arrêtée par Android.`
      : "Relié, mais l'app ne s'est pas encore manifestée.";
  }
  if (m.state === 'online') return `Vu à l'instant (${formatDate(m.lastSeen)})`;
  if (m.state === 'sleeping') return `Parti en veille le ${formatDate(m.reportedAt)}`;
  if (m.state === 'offline') return `Éteint le ${formatDate(m.reportedAt)}`;
  if (m.lastSeen) return `Plus de nouvelles depuis le ${formatDate(m.lastSeen)} : PC éteint, sans Internet, ou agent fermé.`;
  return "Relié, mais l'agent ne s'est pas encore manifesté.";
}

const latency = new Map(); // machineId → texte du dernier test

function describeInfo(info) {
  if (!info) return '';
  const parts = [];
  const screens = info.screens || [];
  const main = screens.find((x) => x.primary) || screens[0];
  if (main) parts.push(`Écran ${main.width}×${main.height}${main.hz ? ` à ${main.hz} Hz` : ''}${screens.length > 1 ? ` (+${screens.length - 1})` : ''}`);
  if (info.gpus?.length) parts.push(info.gpus[0]);
  if (info.network) {
    const kind = { wifi: 'Wi-Fi', ethernet: 'Ethernet' }[info.network.kind] || info.network.adapter || 'Réseau';
    parts.push(`${kind}${info.network.mbps ? ` ${info.network.mbps} Mb/s` : ''}`);
  }
  return parts.join(' · ');
}

function renderMachine(m) {
  const phone = m.platform === 'android';
  const st = STATES[m.state] || STATES.unavailable;
  // Un téléphone ne se réveille pas par le réseau : seul l'état « en ligne » permet d'agir.
  const canWake = !phone && st.enabled === 'wake' && m.wake?.possible === true;
  let enabled = st.enabled === true || canWake;
  let button = phone && st.enabled !== true ? 'TÉLÉPHONE INJOIGNABLE'
    : st.enabled === 'wake' && !canWake ? 'PC INACCESSIBLE' : st.button;
  let tip = '';
  if (st.enabled === true && !remoteReady(m)) {
    enabled = false;
    tip = "Le PC n'a pas encore de connexion temps réel avec MySleep. Mets l'agent à jour ou attends quelques secondes.";
  } else if (phone && st.enabled !== true) {
    tip = "Ouvre l'app MySleep sur le téléphone : elle se reconnecte toute seule.";
  } else if (st.enabled === 'wake' && !canWake) {
    tip = m.wake?.reason || 'Réveil à distance non vérifié sur ce PC.';
  }
  if (m.locked) { enabled = false; tip = 'En pause : ton offre permet moins de PC. Passe à Premium ou oublie un autre PC.'; }

  const li = document.createElement('li');
  li.className = `panel machine machine--${m.state}`;
  li.dataset.id = m.id;
  li.innerHTML = `
    <span class="machine-art">${pixelSvg(phone ? 'tel' : 'pc', { accent: m.state === 'online' ? 'menthe' : 'reve', size: 72 })}</span>
    <div>
      <h2></h2>
      <p class="machine-state"><i class="dot"></i><span></span></p>
      <p class="hint machine-hint"></p>
      <p class="hint machine-meta"></p>
      <p class="hint machine-info"></p>
      <p class="machine-latency" aria-live="polite"></p>
      <details class="wake-box"><summary>Réveil à distance</summary><div class="wake-body"></div></details>
    </div>
    <div class="machine-actions">
      <span class="machine-go"><button class="btn btn--big" type="button" ${enabled ? '' : 'disabled'}></button></span>
      <button class="btn btn--ghost btn--small" type="button" data-ping hidden>Tester la connexion</button>
      <button class="btn btn--ghost btn--small" type="button" data-hold-label="Maintiens pour oublier…">${phone ? 'Oublier ce téléphone' : 'Oublier ce PC'}</button>
    </div>`;
  li.querySelector('h2').textContent = m.name;
  li.querySelector('.machine-state span').textContent = st.label + (m.locked ? ' · EN PAUSE' : '');
  if (m.live) li.querySelector('.machine-state').insertAdjacentHTML('beforeend', '<span class="badge badge--live" data-tip="Connexion permanente avec le PC : l’état change ici en direct">Temps réel</span>');
  li.querySelector('.machine-info').textContent = describeInfo(m.info);
  li.querySelector('.machine-latency').textContent = latency.get(m.id) || '';
  const ping = li.querySelector('[data-ping]');
  ping.hidden = !(m.live && m.state === 'online');
  ping.addEventListener('click', () => testConnection(m));
  li.querySelector('.machine-hint').textContent = stateHint(m);
  if (phone) li.querySelector('.wake-box').remove();
  else renderWake(m, li.querySelector('.wake-box'));
  li.querySelector('.machine-meta').textContent = [m.os, m.version && `${phone ? 'app' : 'agent'} ${m.version}`, `relié le ${formatDate(m.pairedAt)}`].filter(Boolean).join(' · ');
  const go = li.querySelector('.machine-go button');
  go.textContent = button;
  go.addEventListener('click', () => {
    if (m.state === 'online') location.href = `remote.html?pc=${encodeURIComponent(m.id)}`;
    else if (canWake) wakeMachine(m, go);
  });
  if (tip) li.querySelector('.machine-go').dataset.tip = tip;
  initHold(li.querySelector('[data-hold-label]'), async () => {
    try {
      await del(`/api/account/machines/${m.id}`);
      toast(`« ${m.name} » est oublié. ${phone ? "L'app sur ce téléphone" : "L'agent sur ce PC"} devra être relié à nouveau.`, 'ok');
      loadMachines();
    } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); }
  }, 1200);
  return li;
}

let lastCount = null;
async function loadMachines() {
  showMachines(await get('/api/account/machines'));
}

function showMachines(data) {
  const list = data.machines;
  $('#no-machine').hidden = list.length > 0;
  const ul = $('#machine-list');
  ul.hidden = list.length === 0;
  ul.replaceChildren(...list.map(renderMachine));
  $('#machine-count').textContent = `${list.length} / ${data.limit} PC`;
  if (lastCount !== null && list.length > lastCount) {
    toast(`« ${list.at(-1).name} » est relié à ton compte !`, 'ok');
    closePair();
  }
  lastCount = list.length;
  return list;
}

/* ---------- Canal temps réel ---------- */
let live = null;
const pingStarts = new Map(); // nonce → { t0, machineId }

function connectLive(onFirst) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`);
  let opened = false;
  ws.addEventListener('open', () => { opened = true; live = ws; });
  ws.addEventListener('message', (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'machines') { showMachines(msg); onFirst?.(); onFirst = null; }
    if (msg.type === 'ping-result') onPingResult(msg);
    if (msg.type === 'wake-result') onWakeResult(msg);
  });
  ws.addEventListener('close', (e) => {
    live = null;
    if (e.code === 4401) { location.href = '/login.html'; return; }
    // Reconnexion douce ; en attendant, on recharge la liste de temps en temps.
    setTimeout(() => connectLive(null), opened ? 2000 : 15000);
  });
}

// Le test passe par le serveur (navigateur → serveur → PC → serveur → navigateur) : ce n'est PAS
// le chemin d'une session, qui va en direct entre le navigateur et le PC quand c'est possible.
// On fait 3 mesures (la première peut être plus lente) et on sépare les deux moitiés du trajet.
const PING_ROUNDS = 3;
const pingRuns = new Map(); // machineId → { totals: [], pcs: [] }

function setLatencyText(machineId, text) {
  latency.set(machineId, text);
  document.querySelectorAll('#machine-list .machine').forEach((li) => {
    if (li.dataset.id === machineId) li.querySelector('.machine-latency').textContent = text;
  });
}

function sendPing(machineId) {
  const nonce = Math.random().toString(36).slice(2);
  pingStarts.set(nonce, { t0: performance.now(), machineId });
  live.send(JSON.stringify({ type: 'ping', machineId, nonce }));
}

function testConnection(m) {
  if (!live) { toast('Connexion temps réel indisponible, réessaie dans un instant.', 'error'); return; }
  if (pingRuns.has(m.id)) return; // test déjà en cours
  pingRuns.set(m.id, { totals: [], pcs: [] });
  setLatencyText(m.id, 'Test en cours…');
  sendPing(m.id);
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

function onPingResult(msg) {
  const start = pingStarts.get(msg.nonce);
  pingStarts.delete(msg.nonce);
  const run = pingRuns.get(msg.machineId);
  if (!msg.ok || !start || !run) {
    pingRuns.delete(msg.machineId);
    setLatencyText(msg.machineId, msg.error || 'Le test a échoué.');
    return;
  }
  run.totals.push(performance.now() - start.t0);
  if (typeof msg.pcMs === 'number') run.pcs.push(msg.pcMs);
  if (run.totals.length < PING_ROUNDS) { sendPing(msg.machineId); return; }
  pingRuns.delete(msg.machineId);

  const total = Math.round(median(run.totals));
  if (run.pcs.length < PING_ROUNDS) { // ancien serveur sans le détail
    setLatencyText(msg.machineId, `Aller-retour via le serveur : ${total} ms.`);
    return;
  }
  const pc = Math.round(median(run.pcs));
  const you = Math.max(0, total - pc);
  const verdict = (ms) => (ms < 60 ? 'rapide' : ms < 150 ? 'correct' : ms < 300 ? 'lent' : 'très lent');
  let text = `Toi ↔ serveur : ${you} ms (${verdict(you)}) · Serveur ↔ PC : ${pc} ms (${verdict(pc)}). `;
  if (pc >= 150 && pc > you) text += 'La connexion du PC est la partie lente (Wi-Fi faible, box chargée ou envoi saturé ?). ';
  else if (you >= 150 && you > pc) text += 'Ta connexion est la partie lente. ';
  text += 'Une session passe en direct entre toi et le PC quand c’est possible, sans ce détour par le serveur.';
  setLatencyText(msg.machineId, text);
}

/* ---------- Réveil à distance (phase 8) ---------- */
const openWake = new Set(); // cartes dont le panneau réveil est ouvert (garde l'état au rafraîchissement)
let premiumUser = false;

function wakeSend(type, m, extra = {}) {
  if (!live) { toast('Connexion temps réel indisponible, réessaie dans un instant.', 'error'); return false; }
  live.send(JSON.stringify({ type, machineId: m.id, ...extra }));
  return true;
}

function wakeMachine(m, button) {
  if (!wakeSend('wake-now', m)) return;
  button.disabled = true;
  button.textContent = 'DÉMARRAGE EN COURS';
}

const fmt = (ms) => new Date(ms).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

function renderWake(m, box) {
  const w = m.wake || {};
  box.open = openWake.has(m.id);
  box.addEventListener('toggle', () => (box.open ? openWake.add(m.id) : openWake.delete(m.id)));
  const body = box.querySelector('.wake-body');
  const p = (text, cls = 'hint') => { const el = document.createElement('p'); el.className = cls; el.textContent = text; return el; };
  const btn = (text, fn, disabled = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn--ghost btn--small';
    b.textContent = text;
    b.disabled = disabled;
    b.addEventListener('click', fn);
    return b;
  };
  const online = m.state === 'online' && m.live;
  const parts = [];
  if (w.possible) parts.push(p('Réveil à la demande vérifié : le bouton « ALLUMER MON PC » apparaît quand ce PC est en veille.', 'wake-ok'));
  else if (w.reason) parts.push(p(w.reason));

  if (w.analyzed) {
    const c = w.capabilities || {};
    const list = document.createElement('ul');
    list.className = 'wake-facts';
    const fact = (ok, text) => { const li = document.createElement('li'); li.dataset.ok = ok === true ? 'oui' : ok === false ? 'non' : '?'; li.textContent = text; list.append(li); };
    fact(c.timer, `Réveil programmé : ${w.verified.timer ? `vérifié le ${fmt(w.verified.timer)}` : c.timer ? 'possible, à tester' : 'impossible'}`);
    fact(c.wol, `Réveil par le réseau : ${w.verified.wol ? `vérifié le ${fmt(w.verified.wol)}` : c.wol ? 'possible, à tester' : 'impossible'}`);
    if (w.adapter) fact(!w.adapter.usb, `Carte réseau : ${w.adapter.name}${w.adapter.usb ? ' (USB)' : ''}`);
    fact(w.relayLive, w.relayLive ? 'Un autre PC MySleep est allumé sur le même réseau (relais)' : 'Aucun autre PC MySleep allumé sur ce réseau pour relayer le signal');
    fact(false, 'Depuis un arrêt complet : impossible (utilise la veille)');
    parts.push(list);
    for (const n of c.notes || []) parts.push(p(n));
    parts.push(p(`Analyse du ${fmt(w.reportAt)}.`));
  }
  if (w.lastTest) parts.push(p(`Dernier test (${w.lastTest.mode === 'timer' ? 'réveil programmé' : 'réseau'}, ${fmt(w.lastTest.at)}) : ${w.lastTest.ok ? 'réussi' : 'échoué'}. ${w.lastTest.detail}`, w.lastTest.ok ? 'wake-ok' : 'wake-ko'));
  if (w.testing) parts.push(p(`Test en cours depuis ${fmt(w.testing.startedAt)}… le PC va se mettre en veille puis revenir.`, 'wake-ok'));

  const actions = document.createElement('div');
  actions.className = 'wake-actions';
  actions.append(btn(w.analyzed ? 'Analyser à nouveau' : 'Analyser ce PC', () => wakeSend('wake-diagnose', m), !online));
  if (w.analyzed && !w.testing) {
    const confirmSleep = (mode, text) => () => {
      if (confirm(`${text}\n\nCe PC va se mettre en VEILLE dans quelques secondes. Enregistre ton travail. Continuer ?`)) wakeSend('wake-test', m, { mode });
    };
    const c = w.capabilities || {};
    actions.append(btn('Tester le réveil programmé', confirmSleep('timer', 'Le PC doit se réveiller seul 2 minutes après la mise en veille.'), !online || !c.timer));
    actions.append(btn('Tester le réveil réseau', confirmSleep('wol', 'Ton autre PC enverra le signal de réveil 1 minute après la mise en veille.'), !online || !c.wol || !w.relayLive));
    // Pourquoi un test n'est pas possible : on le dit, au lieu d'un bouton grisé sans explication.
    const why = [];
    if (!online) why.push('Les tests demandent que le PC soit allumé et relié au site.');
    if (!c.timer) why.push('Réveil programmé impossible ici : la veille ou les minuteries de réveil ne sont pas disponibles (voir ci-dessus).');
    if (!c.wol) {
      why.push(w.adapter?.kind === 'wifi'
        ? 'Réveil réseau : la carte Wi-Fi n’est pas autorisée à réveiller le PC, ou ne le déclare pas. En Wi-Fi c’est souvent impossible ; un câble Ethernet marche bien mieux.'
        : 'Réveil réseau : la carte réseau n’est pas autorisée à réveiller le PC (Gestionnaire de périphériques → carte réseau → Gestion de l’alimentation → « Autoriser ce périphérique à sortir l’ordinateur du mode veille »), puis relance l’analyse.');
    } else if (!w.relayLive) {
      why.push('Réveil réseau : il faut un AUTRE PC avec MySleep, allumé sur le même réseau (même box), pour envoyer le signal de réveil. MySleep n’ouvre aucun port sur la box, donc le signal ne peut pas venir d’Internet.');
    }
    for (const t of why) parts.push(p(t, 'hint wake-why'));
  }
  parts.push(actions);

  // Réveil programmé (Premium)
  if (w.capabilities?.timer) {
    const sched = document.createElement('div');
    sched.className = 'wake-schedule';
    if (!premiumUser) {
      sched.append(p('Réveil programmé à une heure choisie : réservé à Premium.'));
    } else {
      for (const s of w.schedules || []) {
        const row = document.createElement('p');
        row.className = 'hint';
        row.textContent = `Réveil le ${fmt(s.at)} `;
        row.append(btn('Annuler', () => wakeSend('wake-cancel', m, { id: s.id }), !online));
        sched.append(row);
      }
      const input = document.createElement('input');
      input.type = 'datetime-local';
      input.className = 'input input--small';
      input.setAttribute('aria-label', 'Date et heure du réveil');
      sched.append(input, btn('Programmer un réveil', () => {
        const at = new Date(input.value).getTime();
        if (!input.value || Number.isNaN(at)) { toast('Choisis une date et une heure.', 'error'); return; }
        wakeSend('wake-schedule', m, { at });
      }, !online));
      if (!online) sched.append(p('Le PC doit être allumé pour enregistrer un réveil.'));
    }
    parts.push(sched);
  }
  if (!online && !w.analyzed) parts.push(p("Allume le PC une fois (avec l'agent) pour lancer l'analyse."));
  body.replaceChildren(...parts);
}

function onWakeResult(msg) {
  toast(msg.text, msg.ok ? 'ok' : 'error');
  if (!msg.ok && msg.action === 'now') loadMachines().catch(() => {});
}

/* ---------- Historique des connexions ---------- */
const END_REASONS = {
  'arrêtée': 'fermée', 'durée-max': 'durée max (2 h)', 'remplacée': 'remplacée', 'pc-déconnecté': 'PC déconnecté',
  'navigateur-fermé': 'fenêtre fermée', 'connexion-impossible': 'connexion impossible', 'coupée-sur-le-pc': 'coupée depuis le PC',
  'pc-en-veille': 'PC en veille', 'serveur-redémarré': 'serveur redémarré',
};
async function loadHistory() {
  const { connections, days } = await get('/api/account/connections');
  const ul = $('#history');
  $('#history-empty').hidden = connections.length > 0;
  $('#history-empty').textContent = `Aucune connexion à distance ces ${days} derniers jours.`;
  ul.replaceChildren(...connections.slice(0, 8).map((c) => {
    const li = document.createElement('li');
    const dur = c.connectedAt && c.endedAt ? Math.max(1, Math.round((c.endedAt - c.connectedAt) / 60000)) : null;
    li.innerHTML = '<strong></strong><span class="hint"></span><p class="hint"></p>';
    li.querySelector('strong').textContent = c.machine;
    li.querySelector('span').textContent = formatDate(c.startedAt);
    li.querySelector('p').textContent = [c.device, c.endedAt ? (dur ? `${dur} min` : 'pas de connexion établie') : 'en cours',
      c.reason && (END_REASONS[c.reason] || c.reason), c.relay && 'relais'].filter(Boolean).join(' · ');
    return li;
  }));
}

/* ---------- Relier un PC ---------- */
let pairTimer = 0;
let pollTimer = 0;
function closePair() {
  $('#pair-panel').hidden = true;
  clearInterval(pairTimer);
  clearInterval(pollTimer);
}

async function openPair(button, user) {
  const panel = $('#pair-panel');
  panel.hidden = false;
  $('#pair-upsell').hidden = true;
  panel.querySelector('.pair-box').hidden = false;
  try {
    const { code, expiresAt } = await busy(button, 'Création du code…', () => post('/api/account/machines/pairing-code'));
    $('#pair-code').textContent = code;
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    clearInterval(pairTimer);
    const tick = () => {
      const left = Math.max(0, expiresAt - Date.now());
      const mm = Math.floor(left / 60000);
      const ss = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
      $('#pair-expire').textContent = left ? `Expire dans ${mm}:${ss}` : 'Code expiré. Clique à nouveau sur « Relier un appareil ».';
      $('#pair-wait').hidden = !left;
      if (!left) { clearInterval(pairTimer); clearInterval(pollTimer); $('#pair-code').textContent = '····-····'; }
    };
    tick();
    pairTimer = setInterval(tick, 1000);
    clearInterval(pollTimer);
    pollTimer = setInterval(() => loadMachines().catch(() => {}), 3000);
  } catch (err) {
    if (handleAuthError(err)) return;
    if (err.code === 'machine_limit') {
      panel.querySelector('.pair-box').hidden = true;
      $('#pair-upsell').hidden = false;
      $('#pair-upsell-text').textContent = err.message;
      $('#pair-upsell .btn').hidden = user.plan?.id === 'premium';
    } else {
      closePair();
      toast(err.message, 'error');
    }
  }
}

async function main() {
  initPublicShell();
  const kv = $('#account-kv');
  const machines = $('#machines');
  setLoading(kv);
  setLoading(machines);
  let user;
  try { user = await initAppShell(); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  premiumUser = user.plan?.id === 'premium';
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

  $('#pair-open').addEventListener('click', (e) => openPair(e.currentTarget, user));
  document.querySelector('[data-pair-open]')?.addEventListener('click', (e) => openPair(e.currentTarget, user));
  $('#pair-close').addEventListener('click', closePair);
  $('#pair-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#pair-code').textContent); toast('Code copié.', 'ok'); }
    catch { toast('Copie impossible : recopie le code à la main.', 'error'); }
  });
  $('#pair-site').textContent = location.origin;

  try {
    await loadMachines();
    reveal(machines);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message, 'error');
  }
  loadHistory().catch(() => {});
  // Mises à jour en direct ; si le canal temps réel est coupé, on recharge toutes les 15 s.
  connectLive();
  setInterval(() => { if (!document.hidden && !live) loadMachines().catch(() => {}); }, 15000);
}

main();
