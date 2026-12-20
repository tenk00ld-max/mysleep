// La console MySleep : le code Konami (↑ ↑ ↓ ↓ ← → ← → B A) marche sur toutes les pages.
// - Sur l'accueil, c'est la grande console du haut qui s'allume.
// - Ailleurs, une console de poche dépasse en bas de l'écran : un clic la fait monter,
//   et sa croix et ses boutons permettent de taper le code à la souris.
import { createSheepGame } from './sheep-game.js';
import { hydrateArt } from './pixel.js';
import { getPrefs } from './prefs.js';

const SEQ = ['up', 'up', 'down', 'down', 'left', 'right', 'left', 'right', 'b', 'a'];
const SYMBOL = { up: '↑', down: '↓', left: '←', right: '→', a: 'A', b: 'B' };
const KEYS = { arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', a: 'a', b: 'b' };

let progress = 0;
let homeConsole = null;
let pocket = null;
const games = new Map();

const isTyping = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const anyGameActive = () => [...games.values()].some((g) => g.isActive());

function gameFor(consoleEl) {
  if (!games.has(consoleEl)) {
    games.set(consoleEl, createSheepGame(consoleEl, { onStop: () => renderCode() }));
  }
  return games.get(consoleEl);
}

/** Ajoute une touche au code secret. */
function feed(sym) {
  if (sym === SEQ[progress]) progress++;
  else if (sym === 'up' && progress === 2) progress = 2; // ↑ ↑ ↑ : on garde les deux derniers
  else progress = sym === SEQ[0] ? 1 : 0;
  renderCode();
  if (progress === SEQ.length) {
    progress = 0;
    setTimeout(launch, 180);
  }
}

/** Affiche sur l'écran de chaque console où on en est dans le code. */
function renderCode() {
  document.querySelectorAll('[data-lcd-code]').forEach((row) => {
    row.replaceChildren(...SEQ.map((s, i) => {
      const span = document.createElement('span');
      span.textContent = SYMBOL[s];
      if (i < progress) span.className = 'is-on';
      return span;
    }));
    row.classList.toggle('is-started', progress > 0);
  });
}

function launch() {
  renderCode();
  if (homeConsole) {
    homeConsole.scrollIntoView({ behavior: 'smooth', block: 'center' });
    gameFor(homeConsole).start();
    return;
  }
  if (!pocket) buildPocket(); // cachée dans les préférences : le code la fait quand même monter
  requestAnimationFrame(() => requestAnimationFrame(openPocket));
  gameFor(pocket).start();
}

/** Croix, A, B, Start et Select d'une console. */
function wireControls(consoleEl) {
  consoleEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pad], [data-btn]');
    if (!btn || !consoleEl.contains(btn)) return;
    const name = btn.dataset.pad || btn.dataset.btn;
    const game = gameFor(consoleEl);
    if (game.isActive()) {
      e.preventDefault();
      game.press(name);
      return;
    }
    if (SYMBOL[name]) {
      e.preventDefault();
      feed(name);
      btn.classList.remove('is-hit');
      void btn.offsetWidth; // relance l'animation
      btn.classList.add('is-hit');
    } else if (name === 'start' && consoleEl === pocket) {
      e.preventDefault();
      consoleEl.querySelector('.lcd-code-hint')?.classList.add('is-shown');
    }
  });
}

// --- Console de poche (toutes les pages sauf l'accueil) ---
const POCKET_HTML = `
  <button type="button" class="pocket-handle" aria-label="Sortir la console de poche" data-tip="Une console traîne par là…"></button>
  <button type="button" class="pocket-close" aria-label="Ranger la console" data-tip="Ranger (Échap)">×</button>
  <div class="console-bezel">
    <div class="console-led"><i></i> SOMMEIL</div>
    <div class="lcd" data-lcd>
      <div class="lcd-scene">
        <span class="lcd-star"></span><span class="lcd-star"></span><span class="lcd-star"></span>
        <div class="lcd-title">Pause dodo<small class="lcd-code-hint">entre le code secret</small></div>
        <span class="lcd-moon" data-art="lune" data-accent="reve" data-size="40"></span>
        <span class="lcd-sheep" data-art="mouton" data-accent="reve" data-size="44"></span>
        <div class="lcd-code" data-lcd-code></div>
        <div class="lcd-ground"></div>
      </div>
    </div>
  </div>
  <p class="console-brand"><b>MySleep</b> Poche</p>
  <div class="console-controls">
    ${dpadHtml()}
    <div class="ab"><button type="button" data-btn="b" aria-label="B"><span data-icon="z"></span></button><button type="button" data-btn="a" aria-label="A"><span data-icon="z"></span></button></div>
  </div>
  <div class="console-start">
    <button type="button" data-btn="select">Select</button>
    <button type="button" data-btn="start">Start</button>
  </div>`;

export function dpadHtml() {
  return `<div class="dpad" role="group" aria-label="Croix directionnelle">
      <button type="button" class="dpad-up" data-pad="up" aria-label="Haut"></button>
      <button type="button" class="dpad-left" data-pad="left" aria-label="Gauche"></button>
      <span class="dpad-mid"></span>
      <button type="button" class="dpad-right" data-pad="right" aria-label="Droite"></button>
      <button type="button" class="dpad-down" data-pad="down" aria-label="Bas"></button>
    </div>`;
}

function openPocket() {
  if (!pocket || pocket.classList.contains('is-open')) return;
  pocket.classList.add('is-open');
  pocket.querySelectorAll('.console-controls, .console-start, .pocket-close').forEach((el) => { el.inert = false; });
  pocket.querySelector('.pocket-handle').setAttribute('aria-expanded', 'true');
}
function closePocket() {
  if (!pocket) return;
  gameFor(pocket).stop();
  pocket.classList.remove('is-open');
  pocket.querySelectorAll('.console-controls, .console-start, .pocket-close').forEach((el) => { el.inert = true; });
  pocket.querySelector('.pocket-handle').setAttribute('aria-expanded', 'false');
  pocket.querySelector('.lcd-code-hint')?.classList.remove('is-shown');
}

function buildPocket() {
  pocket = document.createElement('aside');
  pocket.className = 'console pocket';
  pocket.setAttribute('aria-label', 'Console de poche MySleep');
  pocket.innerHTML = POCKET_HTML;
  document.body.append(pocket);
  hydrateArt(pocket);
  pocket.querySelectorAll('.console-controls, .console-start, .pocket-close').forEach((el) => { el.inert = true; });
  pocket.querySelector('.pocket-handle').addEventListener('click', openPocket);
  pocket.querySelector('.pocket-close').addEventListener('click', closePocket);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pocket.classList.contains('is-open') && !gameFor(pocket).isActive()) closePocket();
  });
  // Un clic ailleurs range la console si on ne joue pas.
  document.addEventListener('pointerdown', (e) => {
    if (pocket.classList.contains('is-open') && !pocket.contains(e.target) && !gameFor(pocket).isActive()) closePocket();
  });
  wireControls(pocket);
}

let ready = false;
export function initGameboy() {
  if (ready) return;
  ready = true;

  homeConsole = document.querySelector('.console[data-home-console]');
  if (homeConsole) {
    const old = homeConsole.querySelector('div.dpad:not([role])');
    if (old) old.outerHTML = dpadHtml();
    wireControls(homeConsole);
  } else if (getPrefs().pocket !== false) {
    buildPocket();
  }
  renderCode();

  addEventListener('keydown', (e) => {
    if (anyGameActive() || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    const sym = KEYS[e.key.toLowerCase()];
    if (sym) feed(sym);
  });
  document.querySelectorAll('.secret-hint').forEach((el) => el.addEventListener('click', launch));

  // La préférence « console de poche » peut changer depuis le profil.
  document.addEventListener('ms-prefs', (e) => {
    if (homeConsole) return;
    const want = e.detail.pocket !== false;
    if (want && !pocket) buildPocket();
    if (!want && pocket) { closePocket(); pocket.remove(); games.delete(pocket); pocket = null; }
  });
}
