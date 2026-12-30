import * as THREE from './vendor/three.module.min.js';

const $ = id => document.getElementById(id);
const asset = n => window.ASSETS?.[n] || 'assets/' + n;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- content: edit dishes, prices and moods here ---------- */

const DISHES = [
  { id: 'pepperoni', name: 'Pepperoni', price: 35, text: 'Beef pepperoni crisped into little cups over tomato and mozzarella.',
    bg: '#5a0b06', glow: '#d2321a', ink: '#ffe9c9', light: '#ffe2c0', bits: ['basil', 'tomato', 'grana', 'basil'], n: 22 },
  { id: 'cheesesteak', name: 'Wagyu Cheesesteak', price: 24, text: '100% wagyu, Cooper sharp, fried onions and chopped jalapeños on a seeded roll.',
    bg: '#14110c', glow: '#c98512', ink: '#ffc93c', light: '#ffd38a', bits: ['sesame', 'sesame', 'sesame', 'onion', 'sesame', 'jalapeno'], n: 40, stands: true },
  { id: 'spinach', name: 'Spinach Garlic', price: 34, text: 'A white pie: spinach, garlic, mozzarella, fior di latte and ricotta. No red sauce, nothing missing.',
    bg: '#262b10', glow: '#7f8a3a', ink: '#fbf5e0', light: '#fff4d8', bits: ['grana', 'basil', 'ricotta', 'basil'], n: 22 },
  { id: 'margherita', name: 'Margherita', price: 33, text: 'Built upside down: cheese first, then organic tomatoes, fresh basil and Grana Padano.',
    bg: '#151618', glow: '#33292a', ink: '#ff7d59', light: '#ffe9df', bits: ['basil', 'tomato', 'basil', 'grana'], n: 12 },
  { id: 'pepjal', name: 'Pepperoni Jalapeño', price: 37, text: 'Beef pepperoni and jalapeño with Mike’s Hot Honey over the top.',
    bg: '#3a0f2c', glow: '#d3610f', ink: '#ffcf96', light: '#ffcf9a', bits: ['jalapeno', 'chili', 'jalapeno'], n: 24 },
  { id: 'sonnysway', name: 'Sonny’s Way', price: 38, text: 'The upside down pie: beef pepperoni, fior di latte, fresh ricotta and Grana Padano.',
    bg: '#2a0203', glow: '#7d0f12', ink: '#ffffff', light: '#ffeede', bits: ['ricotta', 'basil', 'grana'], n: 22 },
];

// id, name, price at Sonny's, description, extra: uber = its Uber Eats item, out = sold out, soon = teased, no price yet, days
const MENU = {
  pies: [
    ['plain', 'Plain', 31, 'Organic tomatoes and mozzarella, topped with Grana Padano and olive oil.', { uber: '7e85834a-1f75-55b3-8db1-4d85beebb304' }],
    ['pepperoni', 'Pepperoni', 35, 'Organic tomatoes, mozzarella and beef pepperoni, topped with Grana Padano and olive oil.', { uber: 'bebe2429-6a0c-57a1-a7bd-cb5aea4af508' }],
    ['pepjal', 'Pepperoni Jalapeño', 37, 'Beef pepperoni and jalapeño, topped with Grana Padano and Mike’s Hot Honey.', { uber: 'a5805e9c-e56a-53e9-a77d-e7520a307ef6' }],
    ['sonnysway', '“Sonny’s Way”', 38, 'Upside down beef pepperoni pie with fior di latte, mozzarella and fresh ricotta.', { uber: 'cb9825ae-f94b-5888-88dc-e503b919aee9' }],
    ['pepsausage', 'Pepperoni Sausage', 39, 'Beef pepperoni and pork sausage with mozzarella and fresh ricotta.', { uber: 'ba5bb012-46b5-5f05-acd5-8dd3dd383839' }],
    ['sausagegarlic', 'Sausage Garlic', 36, 'Pork sausage and chopped garlic with organic tomatoes and mozzarella.', { uber: '0802ff27-0d1c-59b5-88e0-b1b37a57cb42' }],
    ['spinach', 'Spinach Garlic', 34, 'White pie with spinach, garlic, mozzarella, fior di latte and ricotta.', { uber: 'ce96f219-90d3-5bd3-813c-28b06a4a72b0' }],
    ['margherita', '“Margherita”', 33, 'Upside down pie with fior di latte, mozzarella and fresh basil.', { uber: '0caf0fc9-564f-559c-b5e4-2e69ddc43dc8' }],
    ['plainjal', 'Plain Jalapeño', 34, 'Organic tomatoes, mozzarella and jalapeño, topped with Grana Padano and olive oil.', { uber: 'ed1506c5-a123-54f6-8493-bdb9ff1e6a37' }],
    ['hotonion', '“Hot Onion” Plain', 33, 'The plain pie with onions and Rosi’s Hot Oil.', { out: true }],
    ['vodka', 'Vodka', 35, 'Mozzarella in a smooth vodka sauce.', { out: true }],
  ],
  sandwiches: [
    ['cheesesteak', 'Wagyu Cheesesteak', 24, '100% wagyu cooked in beef tallow, Cooper sharp, fried onions, chopped jalapeños, seeded roll. No modifications.', { uber: 'c7d119a0-f4fc-5821-967e-fbca2fee895a' }],
    ['caesar', 'Chicken Caesar', 18, 'Chicken cutlets fried in beef tallow, romaine, house Caesar, toasted breadcrumbs and Grana Padano on a sesame roll. Thursday to Sunday only.', { days: [4, 5, 6, 0] }],
    ['buffalo', 'Buffalo Chicken Caesar', 19, 'The Chicken Caesar with the cutlets dunked in house Buffalo sauce. Thursday to Sunday only.', { days: [4, 5, 6, 0] }],
    ['cutlet', 'Chicken Cutlet', 0, 'Prosciutto, fresh mozzarella, long hots and hot honey.', { soon: true }],
    ['vodkaparm', 'Spicy Vodka Parm', 0, 'Chicken parm in spicy vodka sauce with long hots.', { soon: true }],
  ],
  drinks: [
    ['coke', 'Glass Coke', 5, 'Mexican Coca-Cola in the glass bottle.', { uber: 'e7c7ba54-dfd0-5d1f-b8ff-e1db673fdd86' }],
    ['dietcoke', 'Diet Coke', 4, 'Cold can.', { uber: '20026ebf-3490-5b4a-ad66-5a35d30997be' }],
    ['soda', 'Italian Soda', 4, 'A’ Siciliana can from Sicily. Limonata shown, flavors change.', { uber: '247ebe13-36cc-59ea-98a3-491d61704d90' }],
    ['water', 'Water', 4, 'San Benedetto still water in glass.', { uber: 'd4a669f1-9c45-5c0f-a95b-6bb999eb9fe0' }],
    ['cokecan', 'Coke can', 4, '', { out: true }],
    ['sprite', 'Sprite', 5, '', { out: true }],
  ],
};
const EXTRAS = [['burrata', 'Burrata', 7], ['honey', 'Mike’s Hot Honey', 2], ['oil', 'Rosi’s Hot Oil', 2]];
const UBER_MARKUP = 1.14; // every Uber Eats price is the counter price plus 14%
const TOAST = 'https://www.toasttab.com/local/order/sonnys-7501-w-sunset-blvd';
const UBER = 'https://www.ubereats.com/store/sonnys/csYynkZoWD2rU0TkS0PRcA';

/* ---------- page content ---------- */

const PLAN = Object.entries(MENU).flatMap(([kind, list]) => list.map(([id, name, price, text, more]) => ({ id, name, price, text, kind, ...more })));
const item = id => PLAN.find(m => m.id === id);
const usd = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
const uberPrice = p => Math.round(p * UBER_MARKUP * 100) / 100;
const NEXT_UP = '<div class="next-up"><h3>Coming soon</h3><p>Two more sandwiches Sonny’s has teased on TikTok. No price or date yet.</p></div>';
for (const kind of Object.keys(MENU)) {
  $(kind).innerHTML = PLAN.filter(m => m.kind === kind && !(m.out && kind === 'drinks')).map(m => `${m.id === 'cutlet' ? NEXT_UP : ''}<article data-id="${m.id}"${m.out ? ' class="out"' : m.soon ? ' class="soon"' : ''}>
    <div class="pic"><img src="${asset(m.id + '.webp')}" alt="" loading="lazy"></div><h3>${m.name}<b>${m.soon ? 'Soon' : usd(m.price)}</b></h3>${m.text ? `<p>${m.text}</p>` : ''}
    ${m.soon ? '' : m.out ? '<span class="gone-now">Sold out right now</span>' : `<button class="add" data-add="${m.id}" aria-label="Add ${m.name} to your order">Add to order</button>`}</article>`).join('');
}
$('drinksOut').textContent = 'Sold out right now: ' + PLAN.filter(m => m.kind === 'drinks' && m.out).map(m => `${m.name} ${usd(m.price)}`).join(', ') + '.';

// whole pies or slices: the same pictures, cut down to one wedge on a paper plate
const TEASED = 'pepjal'; // the slice in Sonny's coming-soon post
document.querySelectorAll('#pies article:not(.out)').forEach(a => a.insertAdjacentHTML('beforeend', `<span class="slice-note">${a.dataset.id === TEASED ? 'Coming soon' : 'Not announced yet'}</span>`));
document.querySelectorAll('[name=cut]').forEach(r => { r.onchange = () => { $('menu').classList.toggle('slices', r.value === 'slice'); $('sliceIntro').hidden = r.value !== 'slice'; document.querySelector('.head h2').textContent = r.value === 'slice' ? 'Slices, coming soon' : 'Pies only, no slices'; }; if (r.value === 'whole') r.checked = true; });

/* ---------- the order: built here, paid for on Toast or Uber Eats ---------- */

const KEEP = 'sonnys-order';
let bag = [], way = 'pickup';
try { const b = JSON.parse(localStorage.getItem(KEEP)); bag = b.bag.filter(l => item(l.id) && !item(l.id).out && !item(l.id).soon && l.n > 0); way = b.way === 'delivery' ? 'delivery' : 'pickup'; } catch { /* first visit, or storage is off */ }

const canGet = m => way === 'pickup' || !!m.uber;
const extrasOf = l => EXTRAS.filter(x => l.extras.includes(x[0]));
const lineTotal = l => { // extras are priced on Uber Eats itself, so delivery leaves them out of the sum
  const m = item(l.id);
  return way === 'delivery' ? (m.uber ? uberPrice(m.price) * l.n : 0) : (m.price + extrasOf(l).reduce((t, x) => t + x[2], 0)) * l.n;
};
const uberLink = m => `${UBER}?mod=quickView&modctx=${encodeURIComponent(encodeURIComponent(JSON.stringify({
  storeUuid: '72c6329e-4668-583d-ab53-44e44b43d170', sectionUuid: '3a78d4fc-951b-5fc6-9e17-99485da9018b',
  subsectionUuid: { pies: '9bd3a0db-afce-58c5-afc0-b25a61b9754a', sandwiches: 'eb0f2f4c-c6e0-5bc2-b4b1-75cdbed45d61', drinks: '97c1984e-5a06-539e-9d4a-927e0ab4095c' }[m.kind],
  itemUuid: m.uber, showSeeDetailsCTA: true })))}&ps=1`;

function drawBag() {
  const count = bag.reduce((t, l) => t + l.n, 0), total = bag.reduce((t, l) => t + lineTotal(l), 0), delivery = way === 'delivery';
  try { localStorage.setItem(KEEP, JSON.stringify({ bag, way })); } catch { /* the order still works for this visit */ }
  $('count').textContent = count || ''; $('openBag').classList.toggle('full', !!count); $('openBag').setAttribute('aria-label', `Your order, ${count} item${count === 1 ? '' : 's'}`);
  document.querySelectorAll('[name=way]').forEach(r => { r.checked = r.value === way; });
  $('lines').innerHTML = bag.map((l, k) => {
    const m = item(l.id), ok = canGet(m);
    return `<li${ok ? '' : ' class="no"'}><div class="row"><b>${m.name}</b><span>${ok ? '$' + lineTotal(l).toFixed(2) : 'Pickup only'}</span></div>
      <div class="row"><span class="qty"><button data-k="${k}" data-d="-1" aria-label="One less ${m.name}">−</button><i>${l.n}</i><button data-k="${k}" data-d="1" aria-label="One more ${m.name}">+</button></span>
      ${delivery && ok ? `<a href="${uberLink(m).replaceAll('&', '&amp;')}" target="_blank" rel="noopener">Open on Uber Eats</a>` : ''}</div>
      ${m.kind === 'pies' ? `<div class="extras">${EXTRAS.map(([x, n, p]) => `<label><input type="checkbox" data-k="${k}" data-x="${x}"${l.extras.includes(x) ? ' checked' : ''}>${n}${delivery ? '' : ' +$' + p}</label>`).join('')}</div>` : ''}
      ${m.days && ok ? '<p>Thursday to Sunday only.</p>' : ''}</li>`;
  }).join('');
  $('bagBody').hidden = !count; $('empty').hidden = !!count;
  $('total').textContent = '$' + total.toFixed(2);
  $('bagNote').textContent = delivery
    ? 'Uber Eats prices, before its fees, tax and tip. Tap “Open on Uber Eats” beside each item to add it to your cart there, then pay there. Choose any extras on Uber Eats.'
    : 'Before tax and tip. You pick the same items and pay on Sonny’s Toast page. Your list stays here while you do.';
  $('finish').textContent = delivery ? 'Go to Uber Eats' : 'Go to Toast to pay';
  $('finish').href = delivery ? UBER : TOAST;
}
function add(id) {
  const same = bag.find(l => l.id === id && !l.extras.length);
  if (same) same.n++; else bag.push({ id, n: 1, extras: [] });
  drawBag();
  $('said').textContent = `${item(id).name} added to your order`;
  $('openBag').animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], calm ? 0 : 300);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  add(b.dataset.add);
  if (b.dataset.was) return;
  b.dataset.was = b.textContent; b.textContent = 'Added';
  setTimeout(() => { b.textContent = b.dataset.was; delete b.dataset.was; }, 1100);
});
$('lines').addEventListener('click', e => {
  const b = e.target.closest('[data-d]'); if (!b) return;
  const { k, d } = b.dataset;
  bag[k].n += +d; if (bag[k].n < 1) bag.splice(k, 1);
  drawBag();
  ($('lines').querySelector(`[data-k="${k}"][data-d="${d}"]`) || $('closeBag')).focus();
});
$('lines').addEventListener('change', e => {
  const { k, x } = e.target.dataset, l = bag[k];
  l.extras = l.extras.includes(x) ? l.extras.filter(y => y !== x) : [...l.extras, x];
  drawBag(); $('lines').querySelector(`[data-k="${k}"][data-x="${x}"]`).focus();
});
document.querySelectorAll('[name=way]').forEach(r => { r.onchange = () => { way = r.value; drawBag(); }; });
document.querySelectorAll('[data-bag]').forEach(b => { b.onclick = () => $('bag').showModal(); });
$('closeBag').onclick = () => $('bag').close();
$('bag').addEventListener('click', e => { if (e.target === $('bag') || e.target.closest('[data-shut]')) $('bag').close(); });
drawBag();

{ // opening hours, always judged in Los Angeles time
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const la = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'long', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  const today = days.indexOf(la.weekday), min = la.hour * 60 + +la.minute;
  const shut = d => d === 1 || d === 2;
  const open = !shut(today) && min >= 705 && min < 1260;
  $('open').textContent = open ? 'Open now' : 'Closed right now';
  $('hours').innerHTML = [3, 4, 5, 6, 0, 1, 2].map(d => `<li${d === today ? ' class="now"' : ''}><span>${days[d]}</span><span>${shut(d) ? 'Closed' : '11:45 am – 9 pm'}</span></li>`).join('');
}

/* ---------- mood: headline, colour, copy ---------- */

const N = DISHES.length, STEP = Math.PI * 2 / N;
let current = -1, touched = false, tintTop = $('tintA'), tintLow = $('tintB');

function setHeadline(text) {
  const h = $('headline');
  if (h.dataset.text === text) return;
  h.dataset.text = text;
  h.setAttribute('aria-label', text);
  let k = 0;
  h.innerHTML = text.split(' ').map(w => `<span aria-hidden="true">${[...w].map(c => `<i style="--k:${k++}">${c}</i>`).join('')}</span>`).join(' ');
  h.classList.toggle('long', text.length > 13);
}

function setMood(i) {
  if (i === current) return;
  current = i;
  const d = DISHES[i], root = document.documentElement.style;
  [tintTop, tintLow] = [tintLow, tintTop];
  tintTop.style.background = `radial-gradient(90% 75% at 50% 30%, ${d.glow}, transparent 72%), ${d.bg}`;
  tintTop.style.opacity = 1; tintTop.style.zIndex = 1;
  tintLow.style.zIndex = 0;
  tintTop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: calm ? 0 : 900, easing: 'ease-out' });
  root.setProperty('--dish-ink', d.ink);
  root.setProperty('--dish-bg', d.bg);
  $('dName').textContent = d.name; $('dText').textContent = d.text; $('dPrice').textContent = '$' + d.price; $('dAdd').dataset.add = d.id;
  document.querySelectorAll('#dots button').forEach((b, k) => b.setAttribute('aria-current', k === i));
  if (touched) { setHeadline(d.name); $('table').classList.add('touched'); $('hint')?.classList.add('gone'); }
  stage?.mood(d);
}

/* ---------- physics: one angle drives the whole table ---------- */

let angle = 0.9, vel = 0, goal = 0, mode = 'spring', drag = null;
const near = a => Math.round(a / STEP) * STEP;
const front = () => ((Math.round(-angle / STEP) % N) + N) % N;

function go(i) { // shortest way round to dish i
  touched = true;
  const want = -i * STEP;
  goal = want + Math.round((angle - want) / (Math.PI * 2)) * Math.PI * 2;
  mode = 'spring';
  if (calm) { angle = goal; vel = 0; }
}
function nudge(dir) { // arrows queue up, so fast clicks keep spinning
  touched = true;
  goal = (mode === 'spring' ? near(goal) : near(angle)) - dir * STEP;
  mode = 'spring';
  if (calm) { angle = goal; vel = 0; }
}
let friction = 2; // friction of the current glide
function coast() { // where would friction stop it? stretch or shorten that glide so it ends exactly on a dish
  const natural = angle + vel / 1.9;
  goal = near(natural);
  friction = vel / (goal - angle);
  mode = friction > 1 && friction < 5 ? 'glide' : 'spring';
}
function physics(dt) {
  if (mode === 'glide') {            // heavy wood on a bearing: exponential slow-down
    const left = (goal - angle) * Math.exp(-friction * dt);
    vel = friction * left; angle = goal - left;
    if (Math.abs(left) < .002) mode = 'spring';
  } else if (mode === 'spring') {    // settle on the nearest dish, just short of critical damping
    vel += (38 * (goal - angle) - 11 * vel) * dt;
    angle += vel * dt;
  }
}

/* ---------- 3D stage ---------- */

const ORBIT = 6.5, TABLE = 10;
let stage = null;

async function buildStage() {
  const canvas = $('scene');
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, .1, 100);

  // textures, with real progress
  const names = ['table.webp', 'logo.png', ...DISHES.map(d => d.id + '.webp')];
  const bits = [...new Set(DISHES.flatMap(d => d.bits))];
  names.push(...bits.flatMap(b => [`i-${b}.webp`, `i-${b}-soft.webp`]));
  const tex = {}, loader = new THREE.TextureLoader(); let done = 0;
  await Promise.all(names.map(async n => {
    const t = await loader.loadAsync(asset(n));
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = gl.capabilities.getMaxAnisotropy();
    tex[n] = t; $('bar').style.width = ++done / names.length * 100 + '%';
  }));

  // a small dark room with softboxes, only for reflections on wood, steel and oil
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.BoxGeometry(40, 20, 40), new THREE.MeshBasicMaterial({ color: '#17110d', side: THREE.BackSide })));
  for (const [x, y, z, w, h, c, k] of [[0, 9, -12, 16, 5, '#ffd9a8', 7], [-15, 5, 0, 5, 9, '#ffe9d0', 4], [14, 6, 6, 4, 6, '#ff9a5a', 2]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m);
  }
  const pm = new THREE.PMREMGenerator(gl);
  scene.environment = pm.fromScene(env, .04).texture; scene.environmentIntensity = .55;

  scene.add(new THREE.HemisphereLight('#fff3e2', '#2a1408', .75));
  const key = new THREE.DirectionalLight('#ffe2c0', 2.3);
  key.position.set(-8, 15, -3); key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 40 });
  key.shadow.radius = 7; key.shadow.bias = -.001; key.shadow.normalBias = .07;
  scene.add(key);
  const spot = new THREE.SpotLight('#fff0dc', 215, 40, .3, .9, 2); // follows nobody: it waits at the front seat
  spot.position.set(1.5, 14, 11); spot.target.position.set(0, 0, ORBIT); scene.add(spot, spot.target);

  /* the table */
  const table = new THREE.Group(); scene.add(table);
  const wood = new THREE.MeshStandardMaterial({ map: tex['table.webp'], roughness: .42, bumpMap: tex['table.webp'], bumpScale: .6 });
  const top = new THREE.Mesh(new THREE.CircleGeometry(TABLE, 160), wood);
  top.rotation.x = -Math.PI / 2; top.receiveShadow = true; table.add(top);
  const rim = [[0, 0], [.1, -.03], [.2, -.12], [.25, -.28], [.22, -.62], [.05, -.86], [-.8, -1]].map(([r, y]) => new THREE.Vector2(TABLE + r, y));
  table.add(new THREE.Mesh(new THREE.LatheGeometry(rim, 160), new THREE.MeshStandardMaterial({ color: '#4a2a18', roughness: .35, side: THREE.DoubleSide })));

  const lg = tex['logo.png'].image; // the name, branded into the middle of the wood
  const brand = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 5.4 * lg.height / lg.width),
    new THREE.MeshStandardMaterial({ color: '#160904', alphaMap: null, map: tex['logo.png'], transparent: true, opacity: .82, roughness: .9 }));
  brand.rotation.x = -Math.PI / 2; brand.position.y = .012; brand.receiveShadow = true; table.add(brand);

  /* soft contact shadow */
  const blob = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
    const g = x.createRadialGradient(128, 128, 60, 128, 128, 128);
    g.addColorStop(0, 'rgba(0,0,0,.85)'); g.addColorStop(.55, 'rgba(0,0,0,.5)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, 256, 256); return new THREE.CanvasTexture(c);
  })();

  /* a pie is real geometry: its edge follows the photographed crust, which rises and rolls over */
  const pieGeometry = (img, R) => {
    const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, S, S);
    const px = x.getImageData(0, 0, S, S).data;
    const at = (u, v) => 4 * (Math.min(S - 1, Math.max(0, v * S | 0)) * S + Math.min(S - 1, Math.max(0, u * S | 0)));
    const A = 200, K = 64, edge = [];
    for (let a = 0; a < A; a++) {
      const t = a / A * Math.PI * 2; let r = .5;
      while (r > .3 && px[at(.5 + Math.cos(t) * r, .5 + Math.sin(t) * r) + 3] < 200) r -= .002;
      edge.push(r - .006);
    }
    const rim = edge.map((_, a) => (edge[(a + A - 1) % A] + edge[a] * 2 + edge[(a + 1) % A]) / 4);
    const pos = [], uv = [], idx = [];
    for (let k = 0; k <= K; k++) for (let a = 0; a < A; a++) {
      const f = k / K, t = a / A * Math.PI * 2, r = rim[a] * f, u = .5 + Math.cos(t) * r, v = .5 + Math.sin(t) * r;
      const p = f < .07 ? at(.5, .5) : at(u, v), lum = (px[p] + px[p + 1] + px[p + 2]) / 765, white = Math.min(px[p], px[p + 1], px[p + 2]) / 255;
      let y = .06 + .17 * Math.exp(-(((f - .91) / .06) ** 2)) + (f < .84 ? .07 * lum + .22 * Math.max(0, white - .55) : .04 * lum);
      if (f > .945) y *= Math.sqrt(Math.max(0, 1 - ((f - .945) / .055) ** 2));
      pos.push((u - .5) * 2 * R, y, (v - .5) * 2 * R); uv.push(u, 1 - v);
    }
    for (let k = 0; k < K; k++) for (let a = 0; a < A; a++) {
      const b = (a + 1) % A, p = k * A + a, q = k * A + b, r = p + A, s = q + A;
      if (k) idx.push(p, q, r);
      idx.push(q, s, r);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals(); return g;
  };

  const steel = new THREE.MeshStandardMaterial({ color: '#c9cbce', metalness: 1, roughness: .34, side: THREE.DoubleSide });
  const pan = new THREE.LatheGeometry([[0, .05], [.97, .05], [1.02, .07], [1.07, .16], [1.09, .16], [1.075, .1], [1.03, .02], [.9, 0]].map(([r, y]) => new THREE.Vector2(r * 2.55, y)), 120);

  const items = DISHES.map((d, i) => {
    const g = new THREE.Group(), a = i * STEP, t = tex[d.id + '.webp'];
    g.position.set(Math.sin(a) * ORBIT, 0, Math.cos(a) * ORBIT); g.rotation.y = a; table.add(g);
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, opacity: .8 }));
    sh.rotation.x = -Math.PI / 2; sh.position.y = .008; g.add(sh);
    const metal = steel.clone(), tray = new THREE.Mesh(pan, metal); tray.position.y = .015; tray.castShadow = tray.receiveShadow = true; g.add(tray);
    let food;
    if (d.stands) { // photographed at the scene's own camera angle, so it stands facing us
      const h = 5.1 * t.image.height / t.image.width;
      food = new THREE.Mesh(new THREE.PlaneGeometry(5.1, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, alphaTest: .04 }));
      food.renderOrder = 2; scene.add(food);
    } else {
      food = new THREE.Mesh(pieGeometry(t.image, 2.5), new THREE.MeshStandardMaterial({ map: t, roughness: .5, bumpMap: t, bumpScale: 1.6 }));
      food.position.y = .06; food.castShadow = food.receiveShadow = true; g.add(food);
    }
    tray.userData.i = food.userData.i = i;
    return { d, g, food, metal, a };
  });

  /* loose herbs and spices on the wood */
  const strewn = [['basil', 9.1, .5], ['tomato', 8.9, 1.55], ['chili', 9, 2.62], ['basil', 3.3, 3.1], ['onion', 9.05, 3.68], ['grana', 3.2, 1.1], ['jalapeno', 9.1, 4.72], ['basil', 8.8, 5.72], ['grana', 9.2, .62], ['tomato', 3.2, 5.2], ['jalapeno', 9.3, 1.38], ['basil', 9.25, 3.5]];
  strewn.forEach(([n, r, a], k) => {
    const s = n === 'grana' ? .7 : 1, m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), new THREE.MeshStandardMaterial({ map: tex[`i-${n}.webp`], alphaTest: .4, roughness: .6, side: THREE.DoubleSide }));
    m.position.set(Math.sin(a) * r, .07, Math.cos(a) * r); m.rotation.set(-Math.PI / 2 + .08, 0, k * 2.1); m.castShadow = true; table.add(m);
  });

  /* floating ingredients */
  const rnd = (a, b) => a + Math.random() * (b - a);
  const motes = Array.from({ length: 40 }, (_, k) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0 }));
    const close = k % 9 === 4; // a few drift out of focus right by the lens
    s.position.set(rnd(-13, 13), rnd(1.5, 11), close ? rnd(11, 14) : rnd(-9, 6));
    if (close) s.position.x = (k % 2 ? 1 : -1) * rnd(3, 6);
    s.renderOrder = 3; scene.add(s);
    return { s, close, k, sp: rnd(.15, .5), spin: rnd(-.5, .5), ph: rnd(0, 6), alpha: 0, bit: null };
  });
  let moodDish = DISHES[0]; const lightTo = new THREE.Color(moodDish.light);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight, asp = w / h, deg = Math.PI / 180;
    gl.setPixelRatio(Math.min(devicePixelRatio, 2)); gl.setSize(w, h, false);
    cam.aspect = asp;
    cam.fov = 2 * Math.atan(Math.max(Math.tan(15 * deg), Math.tan(10.8 * deg) / asp)) / deg;
    cam.position.set(0, 13.6, 24.2); cam.lookAt(0, 0, 1.1);
    cam.setViewOffset(w, h, 0, -h * (asp < 1 ? -.012 : .092), w, h); // leave the sky to the headline
  }
  new ResizeObserver(resize).observe(canvas); resize();

  const v = new THREE.Vector3(), ray = new THREE.Raycaster();
  return {
    mood(d) { moodDish = d; lightTo.set(d.light); },
    pick(x, y) { // which dish is under the pointer?
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera({ x: (x - r.left) / r.width * 2 - 1, y: 1 - (y - r.top) / r.height * 2 }, cam);
      const hit = ray.intersectObjects([...items.map(o => o.food), ...items.map(o => o.g)], true).find(o => o.object.userData.i !== undefined);
      return hit?.object.userData.i;
    },
    radiansPerPixel() { // so the wood stays under the finger at the front of the table
      const dist = cam.position.distanceTo(v.set(0, 0, ORBIT));
      return 2 * dist * Math.tan(cam.fov * Math.PI / 360) / canvas.clientHeight / ORBIT;
    },
    frame(dt, time) {
      table.rotation.y = angle; table.updateMatrixWorld();
      const ease = 1 - Math.exp(-3 * dt);
      key.color.lerp(lightTo, ease); spot.color.lerp(lightTo, ease);
      for (const o of items) {
        const off = Math.atan2(Math.sin(o.a + angle), Math.cos(o.a + angle)), f0 = Math.max(0, 1 - Math.abs(off) / STEP), f = f0 * f0 * (3 - 2 * f0);
        const depth = (Math.cos(off) + 1) / 2, lum = .36 + .3 * depth + .34 * f, s = .88 + .3 * f;
        o.g.scale.setScalar(s); o.metal.color.set('#c9cbce').multiplyScalar(lum);
        o.food.material.color.setScalar(lum);
        if (o.d.stands) {
          o.g.getWorldPosition(v); v.y += .3 * s;
          const pull = .14; o.food.position.copy(v).lerp(cam.position, pull); // slid along the sight line: same picture, clear of the tray
          o.food.scale.setScalar(s * (1 - pull)); o.food.quaternion.copy(cam.quaternion);
        }
      }
      for (const m of motes) {
        const want = m.k < moodDish.n ? moodDish.bits[m.k % moodDish.bits.length] : null;
        const right = want === m.bit;
        m.alpha += ((right && want ? (m.close ? .75 : .95) : 0) - m.alpha) * (1 - Math.exp(-(right ? 2 : 7) * dt));
        if (!right && m.alpha < .03) {
          m.bit = want;
          if (want) {
            m.s.material.map = tex[`i-${want}${m.close || m.s.position.z < -4 ? '-soft' : ''}.webp`]; m.s.material.needsUpdate = true;
            m.s.scale.setScalar((want === 'sesame' ? .34 : want === 'grana' ? .6 : .85) * (m.close ? 1.3 : 1));
          }
        }
        const p = m.s.position, still = calm ? 0 : 1;
        p.y -= m.sp * dt * still; p.x += (Math.sin(time * .4 + m.ph) * .15 + vel * .5) * dt * still;
        if (p.y < .8) { p.y = 11; m.alpha = 0; }
        if (Math.abs(p.x) > 14) p.x *= -.98;
        m.s.material.opacity = m.alpha * Math.min(1, (p.y - .8) / 1.5, Math.max(0, (11 - p.y) / 1.5));
        m.s.material.rotation = m.ph + time * m.spin * still;
        m.s.visible = m.alpha > .01;
      }
      gl.render(scene, cam);
    },
  };
}

/* ---------- controls ---------- */

$('dots').innerHTML = DISHES.map(d => `<button aria-label="${d.name}"></button>`).join('');
[...$('dots').children].forEach((b, i) => b.onclick = () => go(i));
$('next').onclick = () => nudge(1);
$('prev').onclick = () => nudge(-1);

{
  const c = $('scene');
  c.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d) { e.preventDefault(); nudge(d); }
  });
  c.addEventListener('pointerdown', e => {
    if (e.button || drag || !stage) return;
    c.setPointerCapture(e.pointerId); c.classList.add('held');
    drag = { id: e.pointerId, x: e.clientX, x0: e.clientX, y0: e.clientY, k: stage.radiansPerPixel(), log: [[e.timeStamp, angle]], wasFast: Math.abs(vel) > .6 };
    mode = 'held'; vel = 0;
  });
  c.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    angle += (e.clientX - drag.x) * drag.k; drag.x = e.clientX;
    drag.log.push([e.timeStamp, angle]);
    while (drag.log.length > 2 && e.timeStamp - drag.log[0][0] > 90) drag.log.shift();
    if (Math.abs(e.clientX - drag.x0) > 8) { touched = true; $('hint').classList.add('gone'); }
  });
  const release = e => {
    if (drag?.id !== e.pointerId) return;
    const [t0, a0] = drag.log[0], still = e.timeStamp - drag.log.at(-1)[0] > 80;
    const tap = e.type === 'pointerup' && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8, wasFast = drag.wasFast;
    vel = still ? 0 : Math.max(-14, Math.min(14, (angle - a0) / Math.max(.016, (e.timeStamp - t0) / 1000)));
    drag = null; c.classList.remove('held');
    coast();
    if (tap) { vel = 0; goal = near(angle); mode = 'spring'; const hit = wasFast ? undefined : stage.pick(e.clientX, e.clientY); if (hit !== undefined) go(hit); }
    if (calm) { goal = near(angle); mode = 'spring'; angle = goal; vel = 0; }
  };
  c.addEventListener('pointerup', release);
  c.addEventListener('pointercancel', release);
}

/* ---------- start ---------- */

setHeadline('A World of Flavour');
setMood(0);

let visible = true, last = 0;
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe($('table'));

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(.05, (now - last) / 1000); last = now;
  if (!visible) return;
  for (let k = 0; k < 4; k++) physics(dt / 4);
  setMood(front());
  stage.frame(dt, now / 1000);
}

try {
  stage = await buildStage();
  stage.mood(DISHES[0]);
  if (calm) angle = 0;
  window.sonnys = { get angle() { return angle; }, get vel() { return vel; }, get mode() { return mode; }, get dish() { return DISHES[current].id; } };
  requestAnimationFrame(t => { last = t; tick(t); $('load').classList.add('gone'); });
} catch (err) { // no WebGL: the arrows still work, with a still picture of each dish
  console.error(err);
  const img = new Image(); img.className = 'still'; img.alt = ''; $('scene').replaceWith(img);
  const show = () => { angle = goal; vel = 0; setMood(front()); img.src = asset(DISHES[current].id + '.webp'); };
  document.querySelector('.turn').addEventListener('click', show); show();
  $('load').classList.add('gone'); $('hint').remove();
}
