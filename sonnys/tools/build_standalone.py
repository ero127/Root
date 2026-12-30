"""Pack the whole site into one HTML file that opens with a double-click: sonnys-standalone.html"""
import base64, json, os, re
R = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
T = {'webp': 'image/webp', 'png': 'image/png', 'woff2': 'font/woff2', 'js': 'text/javascript'}
def uri(p): return f"data:{T[p.rsplit('.', 1)[1]]};base64," + base64.b64encode(open(os.path.join(R, p), 'rb').read()).decode()
def text(p): return open(os.path.join(R, p), encoding='utf-8').read()
css = re.sub(r'url\(([\w./-]+)\)', lambda m: f'url({uri(m[1])})', text('style.css'))
js = text('main.js').replace('./vendor/three.module.min.js', uri('vendor/three.module.min.js'))
art = {f: uri('assets/' + f) for f in sorted(os.listdir(os.path.join(R, 'assets')))}
h = text('index.html')
h = h.replace('<link rel="stylesheet" href="style.css">', f'<style>{css}</style>')
h = h.replace('<script type="module" src="main.js"></script>', f'<script>window.ASSETS={json.dumps(art)}</script>\n<script type="module">{js}</script>')
h = re.sub(r'(src|href)="assets/([\w.-]+)"', lambda m: f'{m[1]}="{art[m[2]]}"', h)
open(os.path.join(R, 'sonnys-standalone.html'), 'w', encoding='utf-8').write(h); print(len(h) // 1024, 'KB')
