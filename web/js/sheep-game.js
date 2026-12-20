// Easter egg : ↑ ↑ ↓ ↓ ← → ← → B A transforme l'écran de la console en mini-jeu.
// Le mouton court dans la nuit et saute par-dessus les barrières et les réveils.
import { ART } from './pixel.js';

const W = 160;
const H = 144;
const GROUND = 122;
const C = ['#10142a', '#2b3567', '#6474c4', '#b9c3f2'];

const FENCE = [
  '#......#',
  '#......#',
  '########',
  '#......#',
  '#......#',
  '########',
  '#......#',
  '#......#',
  '#......#',
  '#......#',
];
const CLOCK = [
  '.#......#.',
  '##.####.##',
  '..######..',
  '.##....##.',
  '.#..#...#.',
  '.#..#...#.',
  '.#..###.#.',
  '.##....##.',
  '..######..',
  '.#......#.',
];
const PALETTES = {
  sheep: { '#': C[3], k: C[2], w: C[0] },
  thing: { '#': C[3] },
  moon: { '#': C[3], '+': C[2] },
};

function sprite(rows, palette) {
  const c = document.createElement('canvas');
  c.width = Math.max(...rows.map((r) => r.length));
  c.height = rows.length;
  const g = c.getContext('2d');
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (palette[ch]) { g.fillStyle = palette[ch]; g.fillRect(x, y, 1, 1); }
  }));
  return c;
}

// Le mouton a deux poses de pattes pour courir.
const sheepRows = ART.mouton.slice(0, 10);
const legsA = [...sheepRows.slice(0, 8), '..k....k....', '..k....k....'];
const legsB = [...sheepRows.slice(0, 8), '...k....k...', '..k......k..'];

const KONAMI = ['arrowup', 'arrowup', 'arrowdown', 'arrowdown', 'arrowleft', 'arrowright', 'arrowleft', 'arrowright', 'b', 'a'];

export function initSheepGame() {
  const lcd = document.querySelector('[data-lcd]');
  const consoleEl = document.querySelector('.console');
  if (!lcd || !consoleEl) return;

  let progress = 0;
  addEventListener('keydown', (e) => {
    if (active) return;
    const k = e.key.toLowerCase();
    progress = k === KONAMI[progress] ? progress + 1 : (k === KONAMI[0] ? 1 : 0);
    if (progress === KONAMI.length) { progress = 0; start(); }
  });
  document.querySelector('.secret-hint')?.addEventListener('click', () => start());

  let active = false;
  let canvas, g, raf = 0;
  let sprites;
  let state, sheep, things, speed, score, best, frame, spawnIn, stars, lastT;

  function start() {
    if (active) return;
    active = true;
    consoleEl.classList.add('is-playing');
    consoleEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    lcd.querySelector('.lcd-scene').hidden = true;
    canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    canvas.setAttribute('aria-label', 'Mini-jeu : saute avec Espace, quitte avec Échap');
    lcd.append(canvas);
    g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    sprites = {
      a: sprite(legsA, PALETTES.sheep),
      b: sprite(legsB, PALETTES.sheep),
      fence: sprite(FENCE, PALETTES.thing),
      clock: sprite(CLOCK, PALETTES.thing),
      moon: sprite(ART.lune, PALETTES.moon),
    };
    best = Number(localStorage.getItem('ms-sheep-best')) || 0;
    stars = Array.from({ length: 14 }, () => ({ x: Math.random() * W, y: 8 + Math.random() * 80, s: Math.random() < 0.3 ? 2 : 1 }));
    reset('ready');
    canvas.addEventListener('pointerdown', jump);
    consoleEl.querySelectorAll('[data-btn]').forEach((b) => b.addEventListener('click', jump));
    consoleEl.querySelector('.console-start a')?.addEventListener('click', onStart);
    addEventListener('keydown', onKey);
    lastT = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function stop() {
    active = false;
    cancelAnimationFrame(raf);
    canvas.remove();
    lcd.querySelector('.lcd-scene').hidden = false;
    consoleEl.classList.remove('is-playing');
    consoleEl.querySelectorAll('[data-btn]').forEach((b) => b.removeEventListener('click', jump));
    consoleEl.querySelector('.console-start a')?.removeEventListener('click', onStart);
    removeEventListener('keydown', onKey);
  }

  function reset(s) {
    state = s;
    sheep = { y: GROUND - 10, vy: 0, onGround: true };
    things = [];
    speed = 1.6;
    score = 0;
    frame = 0;
    spawnIn = 70;
  }

  function onStart(e) { e.preventDefault(); jump(); }
  function onKey(e) {
    if (e.key === 'Escape') { stop(); return; }
    if ([' ', 'ArrowUp', 'w', 'W', 'z', 'Z', 'Enter'].includes(e.key)) { e.preventDefault(); jump(); }
  }

  function jump() {
    if (state === 'ready' || state === 'over') { reset('play'); return; }
    if (sheep.onGround) { sheep.vy = -3.5; sheep.onGround = false; }
  }

  function update(k) {
    frame += k;
    for (const st of stars) { st.x -= 0.08 * k * speed; if (st.x < 0) st.x += W; }
    if (state !== 'play') return;
    speed = Math.min(4, 1.6 + score / 400);
    score += 0.25 * k * speed;

    sheep.vy += 0.2 * k;
    sheep.y += sheep.vy * k;
    if (sheep.y >= GROUND - 10) { sheep.y = GROUND - 10; sheep.vy = 0; sheep.onGround = true; }

    spawnIn -= k * speed;
    if (spawnIn <= 0) {
      const r = Math.random();
      if (r < 0.5) things.push({ kind: 'fence', x: W, w: 8, h: 10 });
      else if (r < 0.8) things.push({ kind: 'clock', x: W, w: 10, h: 10 });
      else things.push({ kind: 'fence', x: W, w: 8, h: 10 }, { kind: 'fence', x: W + 9, w: 8, h: 10 });
      spawnIn = 70 + Math.random() * 90;
    }
    for (const t of things) t.x -= speed * k;
    things = things.filter((t) => t.x > -20);

    // collision (boîtes un peu réduites pour être indulgent)
    const sx = 22, sy = sheep.y + 2, sw = 9, sh = 7;
    for (const t of things) {
      const tx = t.x + 1, ty = GROUND - t.h + 1, tw = t.w - 2, th = t.h - 1;
      if (sx < tx + tw && sx + sw > tx && sy < ty + th && sy + sh > ty) {
        state = 'over';
        const s = Math.floor(score);
        if (s > best) { best = s; localStorage.setItem('ms-sheep-best', String(best)); }
      }
    }
  }

  function text(str, x, y, color = C[3], size = 8, align = 'left') {
    g.fillStyle = color;
    g.font = `${size}px "Pixelify Sans", monospace`;
    g.textAlign = align;
    g.fillText(str, x, y);
  }

  function draw() {
    g.fillStyle = C[0];
    g.fillRect(0, 0, W, H);
    for (const st of stars) { g.fillStyle = C[2]; g.fillRect(Math.floor(st.x), Math.floor(st.y), st.s, st.s); }
    g.drawImage(sprites.moon, 128, 12);
    // sol
    g.fillStyle = C[1];
    g.fillRect(0, GROUND, W, H - GROUND);
    g.fillStyle = C[2];
    g.fillRect(0, GROUND, W, 2);
    const off = Math.floor((frame * speed) % 12);
    for (let x = -off; x < W; x += 12) g.fillRect(x, GROUND + 6, 4, 1);

    for (const t of things) g.drawImage(sprites[t.kind], Math.floor(t.x), GROUND - t.h);
    const legs = state === 'play' && sheep.onGround && Math.floor(frame / 6) % 2 ? sprites.b : sprites.a;
    g.drawImage(legs, 20, Math.floor(sheep.y));

    const s = String(Math.floor(score)).padStart(5, '0');
    text(`HI ${String(best).padStart(5, '0')}  ${s}`, W - 6, 10, C[3], 8, 'right');

    if (state === 'ready') {
      text('Compte les moutons', W / 2, 52, C[3], 10, 'center');
      text('A, Espace ou toucher : sauter', W / 2, 68, C[2], 7, 'center');
      text('Échap : rendormir la console', W / 2, 80, C[2], 7, 'center');
    }
    if (state === 'over') {
      text('Réveillé !', W / 2, 54, C[3], 12, 'center');
      text(`${Math.floor(score)} moutons comptés`, W / 2, 70, C[2], 8, 'center');
      text('A pour se rendormir', W / 2, 84, C[2], 7, 'center');
    }
  }

  function loop(t) {
    const k = Math.min((t - lastT) / (1000 / 60), 3); // vitesse indépendante de l'écran (60 Hz)
    lastT = t;
    update(k);
    draw();
    raf = requestAnimationFrame(loop);
  }
}
