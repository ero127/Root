"""Cut the drink photos from Sonny's own delivery listing out of their backgrounds.
usage: python3 tools/cut_drinks.py <dir with GlassCoke.jpg DC.jpg ItalianSoda.jpg Water.jpg>
Bottles and cans have no gaps across, so each row is kept from its first to its last solid pixel."""
import os, sys
import numpy as np
from PIL import Image, ImageFilter
SRC = sys.argv[1]; OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets')

def smooth(v, k):  # running median, so a stray pixel can't dent the outline
    p = np.pad(v, k, mode='edge'); return np.array([np.median(p[i:i + 2 * k + 1]) for i in range(len(v))])

for name, out in [('GlassCoke', 'coke'), ('DC', 'dietcoke'), ('ItalianSoda', 'soda'), ('Water', 'water')]:
    im = Image.open(f'{SRC}/{name}.jpg').convert('RGB'); a = np.array(im).astype(float); h, w = a.shape[:2]
    if name == 'DC':  # plain grey studio backdrop with a cast shadow: outline traced from the picture
        k = h / 500
        pts = [(45, 170, 324), (50, 166, 329), (56, 166, 329), (66, 162, 334), (78, 155, 341), (92, 147, 349), (102, 144, 352), (112, 143, 353),
               (408, 143, 353), (420, 146, 350), (430, 153, 343), (438, 163, 333), (446, 168, 328), (454, 171, 325), (458, 182, 314)]
        ys = np.arange(int(45 * k), int(458 * k)); y0, l0, r0 = np.array(pts, float).T * k
        lo, hi = np.interp(ys, y0, l0), np.interp(ys, y0, r0)
    else:
        on = (255 - a.min(2)) > {'GlassCoke': 25, 'ItalianSoda': 60}.get(name, 9)
        rows = [(y, *np.flatnonzero(on[y])[[0, -1]]) for y in range(h) if on[y].sum() > 8]
        ys, lo, hi = np.array(rows).T; lo, hi = smooth(lo, 3), smooth(hi, 3)
    m = np.zeros((h * 4, w * 4), 'uint8')
    for y in range(int(ys[0]) * 4, int(ys[-1]) * 4 + 4):
        m[y, int(np.interp(y / 4, ys, lo) * 4) + 3:int(np.interp(y / 4, ys, hi) * 4) + 1] = 255
    m = Image.fromarray(m).filter(ImageFilter.GaussianBlur(2)).resize((w, h), Image.LANCZOS)
    im.putalpha(m); im = im.crop(m.point(lambda v: 255 * (v > 20)).getbbox())
    im.resize((im.width * 760 // im.height, 760), Image.LANCZOS).save(f'{OUT}/{out}.webp', quality=88, method=4); print(out, im.size)
