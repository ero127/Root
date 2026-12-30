"""Turn raw generated art into web assets.
usage: python3 tools/prepare_assets.py <raw_dir>
Pies are cropped to their crust and squared, so the 3D scene can trust the circle."""
import sys, os
import numpy as np
from PIL import Image, ImageFilter
RAW = sys.argv[1]; OUT = os.path.join(os.path.dirname(__file__), '..', 'assets')
PIES = 'pepperoni sonnysway vodka spinach hotonion plain pepjal margherita plainjal pepsausage sausagegarlic'.split()

def solid(im, thr=128):
    return Image.fromarray((np.array(im.getchannel('A')) > thr).astype('uint8') * 255).getbbox()

def load(p):
    """Open a cutout and drop the faint haze generators leave in 'transparent' areas."""
    im = Image.open(p).convert('RGBA')
    im.putalpha(im.getchannel('A').point(lambda v: max(0, (v - 40) * 255 // 215)))
    return im

def save(im, name, q=86): im.save(os.path.join(OUT, name + '.webp'), quality=q, method=4)

for n in PIES:
    p = f'{RAW}/{n}.png'
    if not os.path.exists(p): print('missing', n); continue
    im = load(p); im = im.crop(solid(im))
    save(im.resize((1024, 1024), Image.LANCZOS), n); print(n, im.size)

for n in 'cheesesteak caesar buffalo'.split():
    if not os.path.exists(f'{RAW}/{n}.png'): print('missing', n); continue
    im = load(f'{RAW}/{n}.png'); im = im.crop(solid(im))
    im.thumbnail((1200, 1200), Image.LANCZOS); save(im, n); print(n, im.size)

# drinks sheet: one row of separate drinks, cut apart at the empty columns between them
if os.path.exists(f'{RAW}/drinks.png'):
    im = load(f'{RAW}/drinks.png'); on = (np.array(im.getchannel('A')) > 90).sum(0) > 6
    e = np.flatnonzero(np.diff(np.r_[0, on.astype(int), 0])); runs = [r for r in zip(e[::2], e[1::2]) if r[1] - r[0] > 40]
    names = 'coke dietcoke soda water'.split(); assert len(runs) == len(names), runs
    for n, (x, y) in zip(names, runs):
        t = im.crop((max(0, x - 2), 0, y + 2, im.height)); t = t.crop(solid(t, 90)); t.thumbnail((700, 760), Image.LANCZOS); save(t, n); print(n, t.size)

t = Image.open(f'{RAW}/table.png').convert('RGB'); w = t.width; c = int(w * .022)
save(t.crop((c, c, w - c, w - c)).resize((2048, 2048), Image.LANCZOS), 'table', 84)
b = Image.open(f'{RAW}/bg.jpg').convert('RGB'); b.thumbnail((1920, 1920), Image.LANCZOS); save(b, 'room', 72)

# logo: white lettering on oxblood -> white lettering with real transparency
l = np.array(Image.open(f'{RAW}/logo.png').convert('RGB')).astype(float); bg = l[4, 4]
a = np.clip(((l - bg) / (255 - bg)).mean(2), 0, 1); print('oxblood', bg)
im = Image.fromarray(np.dstack([np.full(a.shape + (3,), 255), a * 255]).astype('uint8'), 'RGBA')
im = im.crop(Image.fromarray((a * 255).astype('uint8')).point(lambda v: 255 if v > 20 else 0).getbbox())
im.save(f'{OUT}/logo.png', optimize=True); print('logo', im.size)
Image.open(f'{RAW}/logo.png').convert('RGB').resize((180, 180), Image.LANCZOS).save(f'{OUT}/icon.png')

# ingredient sheet: 4x2 grid of separate items -> individual sprites plus soft-focus copies
s = f'{RAW}/ingredients.png'
if os.path.exists(s):
    im = load(s); W, H = im.size
    for i, n in enumerate('basil tomato onion chili jalapeno grana sesame ricotta'.split()):
        x, y = i % 4, i // 4
        t = im.crop((x * W // 4, y * H // 2, (x + 1) * W // 4, (y + 1) * H // 2)); t = t.crop(solid(t, 90))
        t.thumbnail((224, 224), Image.LANCZOS); q = Image.new('RGBA', (256, 256))
        q.paste(t, ((256 - t.width) // 2, (256 - t.height) // 2)); save(q, 'i-' + n)
        # blur premultiplied so edges don't darken
        r, g, bl, al = q.split(); pm = [Image.composite(ch, Image.new('L', q.size), al).filter(ImageFilter.GaussianBlur(7)) for ch in (r, g, bl)]
        al = al.filter(ImageFilter.GaussianBlur(7)); A = np.maximum(np.array(al).astype(float), 1)
        rgb = np.dstack([np.clip(np.array(ch).astype(float) * 255 / A, 0, 255) for ch in pm])
        save(Image.fromarray(np.dstack([rgb, np.array(al)]).astype('uint8'), 'RGBA'), 'i-' + n + '-soft', 70)
