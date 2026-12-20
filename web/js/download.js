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
    const { files, release, installer } = await get('/api/account/downloads');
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
      tail.innerHTML = 'Compilés automatiquement depuis le code source public du projet sur GitHub. Ensuite, reviens sur <a href="dashboard.html">Mes PC</a> et clique sur « Relier un PC » pour obtenir ton code.';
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
    if (!handleAuthError(err)) box.textContent = err.message;
  }
}

main();
