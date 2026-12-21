// Page « Installer » : un onglet par système, et seulement des fichiers réellement publiés.
import { get } from './api.js';
import { handleAuthError, initAppShell, initPublicShell, toast, formatDate } from './ui.js';
import { setLoading, reveal } from './fx.js';

const $ = (s) => document.querySelector(s);

const size = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} Mo` : `${Math.ceil(b / 1e3)} ko`);

/* ---------- Onglets Windows / Android / Mac / Linux ---------- */
const OS_NAMES = { windows: 'Windows', android: 'Android', mac: 'un Mac', linux: 'Linux', chromeos: 'un Chromebook', ios: 'un iPhone ou un iPad' };
function detectOs() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'mac';
  if (/Linux/.test(ua)) return 'linux';
  return null;
}
const TAB_FOR = { ios: 'android', chromeos: 'linux' }; // iPhone : la note se trouve dans l'onglet Android

function showOs(os, focus = false) {
  for (const tab of document.querySelectorAll('.os-tab')) {
    const on = tab.dataset.os === os;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
    $(`#os-${tab.dataset.os}`).hidden = !on;
  }
}
function initTabs() {
  const tabs = [...document.querySelectorAll('.os-tab')];
  for (const tab of tabs) {
    tab.addEventListener('click', () => { showOs(tab.dataset.os); history.replaceState(null, '', `#${tab.dataset.os}`); });
    tab.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(tab);
      const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
      if (next) { e.preventDefault(); showOs(next.dataset.os, true); }
    });
  }
  const detected = detectOs();
  const fromHash = location.hash.slice(1);
  const start = tabs.some((t) => t.dataset.os === fromHash) ? fromHash : TAB_FOR[detected] || detected || 'windows';
  showOs(start);
  if (detected) $('#os-guess').textContent = `Tu sembles être sur ${OS_NAMES[detected]}.`;
  $('#apk-short').textContent = `${location.host}/download/android`;
}

function renderApk(android) {
  const box = $('#apk');
  if (!android) {
    box.innerHTML = `
      <p><span class="badge badge--wip">En fabrication</span></p>
      <p>L'application est en cours de compilation. Le bouton apparaîtra ici dès que le fichier sera réellement publié.</p>
      <button class="btn" type="button" disabled>Télécharger l'app</button>`;
    return;
  }
  const div = document.createElement('div');
  div.className = 'file-row';
  div.innerHTML = '<div><h3></h3><p class="hint"></p></div><a class="btn btn--big" data-magnetic>Télécharger l\'app</a>';
  div.querySelector('h3').textContent = `MySleep pour Android${android.version ? ` ${android.version}` : ''}`;
  div.querySelector('.hint').textContent = [android.size && size(android.size), android.publishedAt && `publiée le ${formatDate(Date.parse(android.publishedAt))}`, 'fichier APK, hors Play Store']
    .filter(Boolean).join(' · ');
  div.querySelector('a').href = android.url;
  box.replaceChildren(div);
}

async function main() {
  initPublicShell();
  initTabs();
  setLoading($('#files'));
  try { await initAppShell(); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  const box = $('#files');
  try {
    const { files, release, installer, android } = await get('/api/account/downloads');
    renderApk(android);
    reveal($('#apk'));
    if (release || installer) {
      const rows = [];
      const row = (item, title, text, primary) => {
        const div = document.createElement('div');
        div.className = 'file-row';
        div.innerHTML = `<div><h3></h3><p class="hint"></p></div><a class="btn ${primary ? 'btn--big' : 'btn--ghost'}" data-magnetic></a>`;
        div.querySelector('h3').textContent = item.name;
        div.querySelector('.hint').textContent = text;
        div.querySelector('a').textContent = title;
        div.querySelector('a').href = item.url;
        return div;
      };
      if (installer) rows.push(row(installer, "Télécharger l'installateur", 'Recommandé. Installe MySleep pour tous les comptes du PC, avec l’option « écran de connexion, UAC et Ctrl+Alt+Suppr ».', true));
      if (release) rows.push(row(release, 'Version sans installation', 'Un seul fichier à lancer, sans droits administrateur. Ne voit pas l’écran de connexion ni les fenêtres UAC.', !installer));
      const tail = document.createElement('p');
      tail.className = 'hint';
      tail.innerHTML = 'Compilés automatiquement depuis le code source public du projet sur GitHub. Ensuite, reviens sur <a href="dashboard.html">Mes appareils</a> et clique sur « Relier un appareil » pour obtenir ton code.';
      box.replaceChildren(...rows, tail);
      reveal(box);
      return;
    }
    if (files.length === 0) {
      box.innerHTML = `
        <p><span class="badge badge--wip">En fabrication</span></p>
        <p>La première version de l'agent est en cours de compilation. Le lien apparaîtra ici dès que le fichier sera réellement disponible.</p>
        <button class="btn" type="button" disabled>Télécharger l'agent</button>`;
      reveal(box);
      return;
    }
    box.replaceChildren(...files.map((f) => {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.innerHTML = `<div><h3></h3><p class="hint"></p><code></code></div><a class="btn">Télécharger l'agent</a>`;
      row.querySelector('h3').textContent = f.name;
      row.querySelector('.hint').textContent = `${size(f.size)}, mis à jour le ${formatDate(f.updatedAt)}`;
      row.querySelector('code').textContent = `SHA-256 : ${f.sha256}`;
      row.querySelector('a').href = `/api/account/downloads/${encodeURIComponent(f.name)}`;
      return row;
    }));
    reveal(box);
  } catch (err) {
    if (!handleAuthError(err)) { box.textContent = err.message; $('#apk').textContent = err.message; }
  }
}

main();
