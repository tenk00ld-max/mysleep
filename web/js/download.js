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
    const { files, release } = await get('/api/account/downloads');
    if (release) {
      box.innerHTML = `
        <div class="file-row">
          <div>
            <h3></h3>
            <p class="hint">Dernière version, compilée automatiquement depuis le code source public du projet sur GitHub.</p>
          </div>
          <a class="btn btn--big" data-magnetic>Télécharger l'agent</a>
        </div>
        <p class="hint">Ensuite, reviens sur <a href="dashboard.html">Mes PC</a> et clique sur « Relier un PC » pour obtenir ton code.</p>`;
      box.querySelector('h3').textContent = release.name;
      box.querySelector('a.btn').href = release.url;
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
    if (!handleAuthError(err)) box.textContent = err.message;
  }
}

main();
