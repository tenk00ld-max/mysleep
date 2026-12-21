// Pixel art MySleep : chaque dessin est une grille de caractères transformée en SVG net.
//   '#' couleur principale   '+' ombre   'k' nuit (détails)   'w' blanc   '.' transparent

export const ACCENTS = {
  lune:   { main: '#f2e7a6', shade: '#c9b86a', label: 'Lune' },
  reve:   { main: '#9aa6ff', shade: '#6470c9', label: 'Rêve' },
  aurore: { main: '#ff9ec7', shade: '#c96a94', label: 'Aurore' },
  menthe: { main: '#8fe3b0', shade: '#57a87a', label: 'Menthe' },
  or:     { main: '#ffd25e', shade: '#c08a1c', label: 'Or', premium: true },
};

// Dessins Premium : toujours en or, quelle que soit la couleur du profil.
export const PREMIUM_ART = { couronne: 'or', 'mouton-dore': 'or' };
export const ART_LABELS = {
  lune: 'Lune', mouton: 'Mouton', chat: 'Chat', fantome: 'Fantôme', etoile: 'Étoile', oreiller: 'Oreiller',
  couronne: 'Couronne', 'mouton-dore': "Mouton d'or",
};

export const ART = {
  z: [
    '#####',
    '...#.',
    '..#..',
    '.#...',
    '#####',
  ],
  soleil: [
    '#..#..#',
    '.#...#.',
    '..###..',
    '###.###',
    '..###..',
    '.#...#.',
    '#..#..#',
  ],
  croissant: [
    '..###..',
    '.##....',
    '##.....',
    '##.....',
    '##.....',
    '.##....',
    '..###..',
  ],
  loupe: [
    '.####...',
    '#....#..',
    '#....#..',
    '#....#..',
    '.####...',
    '.....##.',
    '......##',
    '.......#',
  ],
  lune: [
    '....####....',
    '..#####.....',
    '.####+......',
    '.###+.......',
    '####+.......',
    '####+.......',
    '####+.......',
    '####+.......',
    '.###+.......',
    '.####+......',
    '..#####.....',
    '....####....',
  ],
  icouronne: [
    '#..#..#',
    '##.#.##',
    '#######',
    '#######',
  ],
  couronne: [
    '............',
    '.#...##...#.',
    '.##..##..##.',
    '.###.##.###.',
    '.##########.',
    '.###w##w###.',
    '.##########.',
    '.##########.',
    '.++++++++++.',
    '.#k#k##k#k#.',
    '.++++++++++.',
    '............',
  ],
  'mouton-dore': [
    '....#.#.#...',
    '....#####...',
    '...######...',
    '..########..',
    '.#########kk',
    '##########kw',
    '.#########kk',
    '..#######...',
    '..k.k..k.k..',
    '..k.k..k.k..',
    '..+......+..',
    '............',
  ],
  mouton: [
    '............',
    '...#####....',
    '..########..',
    '.#########kk',
    '##########kk',
    '##########kw',
    '.#########kk',
    '..#######...',
    '..k.k..k.k..',
    '..k.k..k.k..',
    '............',
    '............',
  ],
  chat: [
    '............',
    '..#.....#...',
    '..##...##...',
    '..#######...',
    '.##kk#kk##..',
    '.#########..',
    '.##########.',
    '############',
    '############',
    '.#########+#',
    '..#########+',
    '............',
  ],
  fantome: [
    '....####....',
    '..########..',
    '.##########.',
    '.##########.',
    '.#kk####kk#.',
    '############',
    '############',
    '#####kk#####',
    '############',
    '############',
    '##.###.###.#',
    '#...#...#...',
  ],
  etoile: [
    '.....##.....',
    '.....##.....',
    '....####....',
    '....####....',
    '############',
    '.##########.',
    '..##k##k##..',
    '...######...',
    '..###..###..',
    '..##....##..',
    '.##......##.',
    '............',
  ],
  oreiller: [
    '............',
    '............',
    '+..........+',
    '.##########.',
    '.##########.',
    '.###kkkk###.',
    '.#####k####.',
    '.####k#####.',
    '.###kkkk###.',
    '.##########.',
    '+..........+',
    '............',
  ],
  pc: [
    '##############',
    '#kkkkkkkkkkkk#',
    '#k####kkkkkkk#',
    '#kkkk#kkkkkkk#',
    '#kkk#kkkk###k#',
    '#kk#kkkkkk#kk#',
    '#k####kkk###k#',
    '#kkkkkkkkkkkk#',
    '##############',
    '.....####.....',
    '...########...',
    '..............',
  ],
  tel: [
    '.########.',
    '#kkkkkkkk#',
    '#k###kkkk#',
    '#kkkkkkkk#',
    '#kk####kk#',
    '#kkkkkkkk#',
    '#k#####kk#',
    '#kkkkkkkk#',
    '#kkkkkkkk#',
    '#kkkkkkkk#',
    '##########',
    '####kk####',
    '.########.',
  ],
  cloche: [
    '.....##.....',
    '...######...',
    '..########..',
    '..########..',
    '..########..',
    '.##########.',
    '############',
    '............',
    '.....##.....',
    '............',
  ],
};

const COLORS = (accent) => ({
  '#': accent.main,
  '+': accent.shade,
  k: '#0d0e1a',
  w: '#e6e8f5',
});

/** Renvoie le code SVG d'un dessin. */
export function pixelSvg(name, { accent = 'lune', size = 48, title = '' } = {}) {
  const rows = ART[name] || ART.lune;
  const palette = COLORS(ACCENTS[PREMIUM_ART[name] || accent] || ACCENTS.lune);
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  let rects = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const fill = palette[row[x]];
      if (fill) rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${fill}"/>`;
    }
  });
  const label = title ? `role="img" aria-label="${title}"` : 'aria-hidden="true"';
  return `<svg class="px-art" viewBox="0 0 ${w} ${h}" width="${size}" height="${Math.round((size * h) / w)}" shape-rendering="crispEdges" ${label}>${rects}</svg>`;
}

/**
 * Dessin monochrome (couleur = currentColor), qui prend la taille de son conteneur.
 * Utilisé pour les Z, les icônes soleil / lune / loupe.
 */
export function pixelIcon(name) {
  const rows = ART[name];
  const w = Math.max(...rows.map((r) => r.length));
  let rects = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== '.') rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02"/>`;
    }
  });
  return `<svg viewBox="0 0 ${w} ${rows.length}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

/** Remplace chaque <span data-art="nom"> de la page par son dessin. */
export function hydrateArt(root = document) {
  root.querySelectorAll('[data-art]').forEach((el) => {
    el.innerHTML = pixelSvg(el.dataset.art, {
      accent: el.dataset.accent || 'lune',
      size: Number(el.dataset.size) || 48,
      title: el.dataset.title || '',
    });
  });
  // Les Z qui montent sont dessinés en pixels (la police rend le Z comme un 2 ou un S).
  root.querySelectorAll('.zzz > span, [data-icon]').forEach((el) => {
    el.innerHTML = pixelIcon(el.dataset.icon || 'z');
  });
}

/** Avatar d'un profil : la photo importée si elle est choisie, sinon le dessin en pixels. */
export function avatarHtml(profile, size = 48) {
  if (profile?.useImage && /^data:image\/(png|jpeg|webp);base64,/.test(profile.image || '')) {
    const img = document.createElement('img');
    img.className = 'avatar-img';
    img.src = profile.image;
    img.alt = '';
    img.width = size;
    img.height = size;
    return img.outerHTML;
  }
  return pixelSvg(profile?.avatar || 'lune', { accent: profile?.accent || 'lune', size });
}
