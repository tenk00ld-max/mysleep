// Effets visuels de MySleep. Chaque effet est indépendant et désactivé
// automatiquement quand l'utilisateur demande moins d'animations.

const reduced = () =>
  document.documentElement.dataset.motion === 'reduced' ||
  (document.documentElement.dataset.motion !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

/* -------------------------------------------------------------------------
   Lumière qui suit la souris (fond + reflet sur les surfaces)
   ------------------------------------------------------------------------- */
export function initSpotlight() {
  const root = document.documentElement;
  let frame = 0;
  let last = null;
  addEventListener('pointermove', (e) => {
    last = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      root.style.setProperty('--cx', `${last.clientX}px`);
      root.style.setProperty('--cy', `${last.clientY}px`);
      const panel = last.target.closest?.('.panel');
      if (panel) {
        const r = panel.getBoundingClientRect();
        panel.style.setProperty('--mx', `${last.clientX - r.left}px`);
        panel.style.setProperty('--my', `${last.clientY - r.top}px`);
      }
    });
  }, { passive: true });
}

/* -------------------------------------------------------------------------
   Bouton magnétique : il se penche vers la souris, et son texte un peu plus
   ------------------------------------------------------------------------- */
export function initMagnetic(root = document) {
  const els = [...root.querySelectorAll('[data-magnetic]')];
  els.forEach((el) => {
    if (el.querySelector(':scope > .mag-label')) return;
    const label = document.createElement('span');
    label.className = 'mag-label';
    label.append(...el.childNodes);
    el.append(label);
  });
  if (!els.length || initMagnetic.bound) return;
  initMagnetic.bound = true;
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || reduced()) return;
    document.querySelectorAll('[data-magnetic]').forEach((el) => {
      if (el.disabled || el.classList.contains('is-progress')) return;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      const near = Math.abs(dx) < r.width / 2 + 24 && Math.abs(dy) < r.height / 2 + 24;
      const label = el.querySelector(':scope > .mag-label');
      if (near) {
        el.classList.add('is-near');
        el.style.transform = `translate(${dx * 0.1}px, ${dy * 0.18}px)`;
        if (label) label.style.transform = `translate(${dx * 0.07}px, ${dy * 0.12}px)`;
      } else if (el.classList.contains('is-near')) {
        el.classList.remove('is-near');
        el.style.transform = '';
        if (label) label.style.transform = '';
      }
    });
  }, { passive: true });
}

/* -------------------------------------------------------------------------
   Onglet glissant : l'avant part en premier, l'arrière rattrape
   ------------------------------------------------------------------------- */
export function initSlider(container, itemSelector, isActive) {
  const ind = document.createElement('span');
  ind.className = 'slide-indicator';
  ind.setAttribute('aria-hidden', 'true');
  container.prepend(ind);
  let prevLeft = null;

  const moveTo = (item) => {
    if (!item) { ind.classList.remove('is-on'); prevLeft = null; return; }
    const l = item.offsetLeft;
    const r = container.clientWidth - (item.offsetLeft + item.offsetWidth);
    if (prevLeft === null) {
      // première apparition : pas de glissement
      ind.style.transition = 'none';
      requestAnimationFrame(() => { ind.style.transition = ''; });
    } else {
      ind.dataset.dir = l > prevLeft ? 'right' : 'left';
    }
    ind.style.setProperty('--l', `${l}px`);
    ind.style.setProperty('--r', `${r}px`);
    ind.style.top = `${item.offsetTop}px`;
    ind.style.height = `${item.offsetHeight}px`;
    ind.style.bottom = 'auto';
    ind.classList.add('is-on');
    prevLeft = l;
  };
  const items = () => [...container.querySelectorAll(itemSelector)];
  const active = () => items().find(isActive);

  container.addEventListener('pointerover', (e) => {
    const item = e.target.closest(itemSelector);
    if (item && container.contains(item)) moveTo(item);
  });
  container.addEventListener('focusin', (e) => {
    const item = e.target.closest(itemSelector);
    if (item) moveTo(item);
  });
  container.addEventListener('pointerleave', () => moveTo(active()));
  addEventListener('resize', () => moveTo(active()));
  document.fonts?.ready.then(() => moveTo(active()));
  moveTo(active());
  return { refresh: () => moveTo(active()) };
}

/* -------------------------------------------------------------------------
   Maintenir pour confirmer : lâcher trop tôt vide la jauge
   ------------------------------------------------------------------------- */
export function initHold(btn, onConfirm, duration = 1200) {
  btn.classList.add('hold');
  const label = btn.textContent.trim();
  const holdLabel = btn.dataset.holdLabel || 'Maintiens…';
  btn.innerHTML = '<span class="hold-fill"></span><span class="hold-text"></span>';
  const text = btn.querySelector('.hold-text');
  text.textContent = label;
  btn.dataset.tip ||= 'Maintiens le bouton enfoncé pour confirmer';
  btn.setAttribute('aria-description', 'Maintiens le bouton enfoncé pour confirmer');

  let p = 0;
  let holding = false;
  let last = 0;
  let raf = 0;
  let done = false;

  const tick = (t) => {
    const dt = last ? t - last : 16;
    last = t;
    p = holding ? p + dt / duration : p - dt / (duration * 0.45);
    p = clamp(p, 0, 1);
    btn.style.setProperty('--hold', String(p));
    if (p >= 1 && !done) {
      done = true;
      holding = false;
      btn.classList.remove('is-holding');
      text.textContent = 'Confirmé';
      Promise.resolve(onConfirm()).finally(() => {
        setTimeout(() => { done = false; p = 0; btn.style.setProperty('--hold', '0'); text.textContent = label; }, 600);
      });
      raf = 0;
      return;
    }
    if (holding || p > 0) raf = requestAnimationFrame(tick);
    else { raf = 0; last = 0; text.textContent = label; }
  };
  const start = () => {
    if (done || btn.disabled) return;
    holding = true;
    btn.classList.add('is-holding');
    text.textContent = holdLabel;
    last = 0;
    if (!raf) raf = requestAnimationFrame(tick);
  };
  const stop = () => {
    if (!holding) return;
    holding = false;
    btn.classList.remove('is-holding');
    if (!raf) raf = requestAnimationFrame(tick);
  };
  btn.addEventListener('pointerdown', (e) => { btn.setPointerCapture?.(e.pointerId); start(); });
  btn.addEventListener('pointerup', stop);
  btn.addEventListener('pointercancel', stop);
  btn.addEventListener('lostpointercapture', stop);
  btn.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start(); }
  });
  btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') stop(); });
  btn.addEventListener('click', (e) => e.preventDefault());
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* -------------------------------------------------------------------------
   Menu qui sort du bouton cliqué
   ------------------------------------------------------------------------- */
export function initMenu(trigger, menu) {
  const open = () => {
    menu.hidden = false;
    menu.classList.remove('is-closing');
    const m = menu.getBoundingClientRect();
    const t = trigger.getBoundingClientRect();
    menu.style.setProperty('--ox', `${t.left + t.width / 2 - m.left}px ${t.top + t.height / 2 - m.top}px`);
    // relance l'animation d'entrée
    menu.style.animation = 'none';
    void menu.offsetWidth;
    menu.style.animation = '';
    trigger.setAttribute('aria-expanded', 'true');
    menu.querySelector('a, button')?.focus({ preventScroll: true });
  };
  const close = (focusTrigger = false) => {
    if (menu.hidden || menu.classList.contains('is-closing')) return;
    trigger.setAttribute('aria-expanded', 'false');
    menu.classList.add('is-closing');
    menu.addEventListener('animationend', () => { menu.hidden = true; menu.classList.remove('is-closing'); }, { once: true });
    if (focusTrigger) trigger.focus();
  };
  trigger.setAttribute('aria-haspopup', 'true');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', (e) => { e.preventDefault(); menu.hidden ? open() : close(); });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !trigger.contains(e.target)) close();
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('a, button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') close(true);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  });
  return { open, close };
}

/* -------------------------------------------------------------------------
   La recherche qui s'ouvre : la loupe se déroule en champ de texte
   ------------------------------------------------------------------------- */
export function initSearch(box, entries) {
  const toggle = box.querySelector('.search-toggle');
  const input = box.querySelector('input');
  const list = box.querySelector('.search-results');
  let sel = 0;
  let shown = [];

  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const render = () => {
    const q = norm(input.value.trim());
    shown = entries.filter((e) => !q || norm(`${e.label} ${e.keywords || ''}`).includes(q)).slice(0, 7);
    sel = Math.min(sel, Math.max(shown.length - 1, 0));
    list.replaceChildren(...(shown.length ? shown.map((e, i) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === sel));
      li.id = `search-opt-${i}`;
      li.innerHTML = '<button type="button" class="menu-item" tabindex="-1"><span></span><span class="hint"></span></button>';
      li.querySelector('span').textContent = e.label;
      li.querySelector('.hint').textContent = e.hint || '';
      li.querySelector('button').addEventListener('pointerdown', (ev) => { ev.preventDefault(); run(e); });
      return li;
    }) : [Object.assign(document.createElement('li'), { className: 'hint', textContent: 'Aucun résultat. Essaie « profil » ou « thème ».' })]));
    input.setAttribute('aria-activedescendant', shown.length ? `search-opt-${sel}` : '');
  };
  const run = (e) => {
    close();
    if (e.href) location.href = e.href;
    else e.action?.();
  };
  const open = () => {
    box.classList.add('is-open');
    toggle.setAttribute('aria-expanded', 'true');
    list.hidden = false;
    sel = 0;
    render();
    setTimeout(() => input.focus(), 60);
  };
  const close = () => {
    box.classList.remove('is-open');
    toggle.setAttribute('aria-expanded', 'false');
    list.hidden = true;
    input.value = '';
  };
  toggle.addEventListener('click', () => (box.classList.contains('is-open') ? close() : open()));
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(shown.length, 1); render(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + shown.length) % Math.max(shown.length, 1); render(); }
    if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); run(shown[sel]); }
    if (e.key === 'Escape') { close(); toggle.focus(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (!box.contains(document.activeElement)) close(); }, 120));
  addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
      e.preventDefault();
      open();
    }
  });
  return { open, close };
}

/* -------------------------------------------------------------------------
   Bulle qui balance selon la vitesse de la souris
   ------------------------------------------------------------------------- */
export function initTips() {
  if (initTips.bound) return;
  initTips.bound = true;
  const bubble = document.createElement('div');
  bubble.className = 'tip-bubble';
  bubble.setAttribute('aria-hidden', 'true');
  document.body.append(bubble);

  let target = null;
  let x = 0, y = 0, lastX = 0, lastT = 0, angle = 0, goal = 0, raf = 0;

  const loop = () => {
    angle += (goal - angle) * 0.18;
    goal *= 0.88; // la bulle revient doucement à la verticale
    bubble.style.transform = `translate(${x}px, ${y + 24}px) translateX(-50%) rotate(${angle}deg)`;
    raf = target || Math.abs(angle) > 0.1 ? requestAnimationFrame(loop) : 0;
  };
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = e.target.closest?.('[data-tip]');
    if (el !== target) {
      target = el;
      if (el) { bubble.textContent = el.dataset.tip; bubble.classList.add('is-on'); }
      else bubble.classList.remove('is-on');
    }
    const now = performance.now();
    const dt = Math.max(now - lastT, 8);
    const vx = (e.clientX - lastX) / dt; // pixels par milliseconde
    lastX = e.clientX; lastT = now;
    x = e.clientX; y = e.clientY;
    if (!reduced()) goal = clamp(goal - vx * 9, -22, 22);
    if (!raf) raf = requestAnimationFrame(loop);
  }, { passive: true });
  addEventListener('pointerdown', () => { target = null; bubble.classList.remove('is-on'); });
}

/* -------------------------------------------------------------------------
   Chargement qui passe le relais au contenu
   ------------------------------------------------------------------------- */
export function setLoading(el) {
  el.classList.add('loadable', 'is-loading');
  el.setAttribute('aria-busy', 'true');
}
export function reveal(el) {
  el.classList.remove('is-loading');
  el.removeAttribute('aria-busy');
  if (reduced()) return;
  el.classList.add('is-revealing');
  setTimeout(() => el.classList.remove('is-revealing'), 850);
}

/* -------------------------------------------------------------------------
   Interrupteur (switch)
   ------------------------------------------------------------------------- */
export function initSwitch(sw, onChange) {
  sw.setAttribute('role', 'switch');
  if (!sw.hasAttribute('aria-checked')) sw.setAttribute('aria-checked', 'false');
  sw.addEventListener('click', () => {
    const on = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(on));
    onChange?.(on);
  });
}
