// Page « Installer l'agent » : n'affiche que les fichiers réellement présents sur le serveur.
import { get } from './api.js';
import { handleAuthError, initAppShell, initPublicShell, toast, formatDate } from './ui.js';
import { setLoading, reveal } from './fx.js';

const $ = (s) => document.querySelector(s);

const size = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} Mo` : `${Math.ceil(b / 1e3)} ko`);

async function main() {
  initPublicShell();
  setLoading($('#files'));
  try { await initAppShell(); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'error'); return; }

  const box = $('#files');
  try {
    const { files } = await get('/api/account/downloads');
    if (files.length === 0) {
      box.innerHTML = `
        <p><span class="badge badge--wip">En fabrication</span></p>
        <p>L'agent Windows est la prochaine étape du projet. Dès qu'un installateur sera déposé sur le serveur, il apparaîtra ici avec son empreinte de vérification.</p>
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
    if (!handleAuthError(err)) box.textContent = err.message;
  }
}

main();
