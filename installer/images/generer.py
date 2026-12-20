"""Génère les images de l'installateur MySleep (aux couleurs du site).

    python3 installer/images/generer.py

Produit, dans ce dossier :
  - cote-<L>x<H>.png  : image de gauche des pages Bienvenue / Terminé (ratio 164:314),
                        une par réglage d'échelle Windows (100 % → 250 %) ;
  - lune-<T>.png      : petite image carrée en haut à droite des autres pages.
Le dessin est en pixels (même lune que le site et l'agent). Nécessite Pillow.
"""
from pathlib import Path
import random

from PIL import Image, ImageDraw, ImageFont

ICI = Path(__file__).resolve().parent
POLICE = ICI.parent.parent / 'agent' / 'MySleep.Agent' / 'ui' / 'fonts' / 'pixelify-600.ttf'

BG = (11, 12, 24)        # --bg
BG2 = (21, 24, 56)       # --bg-2
ACCENT = (242, 231, 166)  # --accent
ACCENT_BORD = (201, 184, 106)
ETOILE = (58, 63, 107)
ETOILE_VIVE = (199, 205, 245)
TEXTE = (232, 234, 247)
DISCRET = (162, 168, 201)

LUNE = [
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
]

# Tailles exactes de la zone d'image selon l'échelle (documentation Inno Setup 6.7).
COTE = [(202, 386), (269, 515), (336, 643), (403, 772), (430, 824), (498, 953), (534, 1022)]
PETITE = [58, 77, 97, 116, 124, 143, 159]


def degrade(l, h):
    img = Image.new('RGB', (l, h), BG)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        # plus clair en haut (le « ciel » du site), plus sombre en bas
        c = tuple(round(BG2[i] * (1 - t) + BG[i] * t) for i in range(3))
        d.line([(0, y), (l, y)], fill=c)
    return img


def lune(d, x0, y0, u):
    for y, ligne in enumerate(LUNE):
        for x, c in enumerate(ligne):
            if c == '.':
                continue
            d.rectangle([x0 + x * u, y0 + y * u, x0 + (x + 1) * u - 1, y0 + (y + 1) * u - 1],
                        fill=ACCENT if c == '#' else ACCENT_BORD)


def etoiles(d, l, h, u, graine, zone_libre):
    rnd = random.Random(graine)
    for _ in range(int(l * h / (u * u) / 55)):
        x = rnd.randrange(0, l // u) * u
        y = rnd.randrange(0, int(h * 0.72) // u) * u
        if zone_libre[0] <= x <= zone_libre[2] and zone_libre[1] <= y <= zone_libre[3]:
            continue
        vive = rnd.random() < 0.18
        d.rectangle([x, y, x + u - 1, y + u - 1], fill=ETOILE_VIVE if vive else ETOILE)
        if vive and rnd.random() < 0.5:  # petite croix scintillante
            for dx, dy in ((-u, 0), (u, 0), (0, -u), (0, u)):
                d.rectangle([x + dx, y + dy, x + dx + u - 1, y + dy + u - 1], fill=ETOILE)


def cote(l, h):
    img = degrade(l, h)
    d = ImageDraw.Draw(img)
    u = max(2, round(l / 64))             # taille d'un « pixel » du dessin
    tl = u * 2                             # pixels de la lune un peu plus gros
    lx = (l - 12 * tl) // 2
    ly = round(h * 0.22)
    # Pas d'étoiles derrière la lune et le texte (lisibilité).
    etoiles(d, l, h, u, l, (lx - 4 * u, ly - 4 * u, l - lx + 4 * u, ly + 12 * tl + round(h * 0.30)))
    lune(d, lx, ly, tl)

    # Nom en Pixelify Sans, centré sous la lune.
    f = ImageFont.truetype(str(POLICE), max(16, round(l / 5.2)))
    nom = 'MySleep'
    bb = d.textbbox((0, 0), nom, font=f)
    ty = ly + 12 * tl + round(h * 0.06)
    d.text(((l - (bb[2] - bb[0])) // 2 - bb[0], ty), nom, font=f, fill=TEXTE)

    f2 = ImageFont.truetype(str(POLICE), max(13, round(l / 13)))
    sous = 'ton PC partout'
    bb2 = d.textbbox((0, 0), sous, font=f2)
    d.text(((l - (bb2[2] - bb2[0])) // 2 - bb2[0], ty + (bb[3] - bb[1]) + round(h * 0.03)),
           sous, font=f2, fill=DISCRET)

    # Sol en pixels (collines sombres) pour ancrer l'image.
    rnd = random.Random(7)
    base = round(h * 0.86)
    hauteur = 0
    for x in range(0, l, u):
        hauteur = max(0, min(4, hauteur + rnd.choice((-1, 0, 0, 1))))
        d.rectangle([x, base - hauteur * u, x + u - 1, h], fill=(27, 31, 66))
    return img


def petite(t):
    img = Image.new('RGBA', (t, t), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = max(1, (t * 3 // 4) // 12)
    o = (t - 12 * u) // 2
    lune(d, o, o, u)
    return img


def main():
    for l, h in COTE:
        cote(l, h).save(ICI / f'cote-{l}x{h}.png', optimize=True)
    for t in PETITE:
        petite(t).save(ICI / f'lune-{t}.png', optimize=True)
    print('Images générées dans', ICI)


if __name__ == '__main__':
    main()
