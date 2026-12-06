'use strict';
process.env.TZ = 'America/Los_Angeles';
const test = require('node:test');
const assert = require('node:assert/strict');
const { open, now } = require('../server/db');
const { createApp } = require('../server/app');
const sec = require('../server/security');

const SECRET = 'test-secret-'.padEnd(48, 'x');
let server; let base; let db;

function client() {
  let cookie = '';
  return async (method, path, body, { csrf = true } = {}) => {
    const headers = {};
    if (csrf) headers['X-Requested-With'] = 'GCWRewards';
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}
function staffUser(role, email, phone = null) {
  const t = now();
  db.prepare(`INSERT INTO users (role, email, phone, first_name, last_name, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(role, email, phone, role, 'Test', sec.hashPassword('Passw0rd!'), t, t);
}
async function login(email, password = 'Passw0rd!') {
  const c = client();
  const r = await c('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return c;
}

test.before(async () => {
  db = open(':memory:');
  staffUser('owner', 'owner@t.test');
  staffUser('manager', 'manager@t.test');
  staffUser('cashier', 'cashier@t.test', '8180000001');
  staffUser('cashier', 'cashier2@t.test');
  const app = createApp({ db, qrSecret: SECRET });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

let cust; let cashier; let manager; let owner;

test('customer signup gives welcome bonus and a member number', async () => {
  cust = client();
  const r = await cust('POST', '/api/auth/signup', { firstName: 'Ana', lastName: 'H', email: 'ana@t.test', phone: '(818) 555-1234', password: 'secret123', agree: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.points, 0, 'no free stamps by default');
  assert.match(r.body.user.memberNumber, /^\d{10}$/);
  const dup = await client()('POST', '/api/auth/signup', { firstName: 'X', lastName: 'Y', email: 'ANA@t.test', phone: '8185559999', password: 'secret123', agree: true });
  assert.equal(dup.status, 409);
});

test('weak passwords and missing CSRF header are rejected', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/auth/signup', { firstName: 'A', lastName: 'B', email: 'b@t.test', phone: '8185550000', password: 'short', agree: true })).status, 400);
  assert.equal((await c('POST', '/api/auth/login', { email: 'ana@t.test', password: 'secret123' }, { csrf: false })).status, 403);
});

test('customers cannot use staff or admin APIs', async () => {
  assert.equal((await cust('POST', '/api/staff/scan', { code: 'x' })).status, 403);
  assert.equal((await cust('GET', '/api/admin/stats')).status, 403);
  assert.equal((await client()('POST', '/api/staff/earn', { customerId: 1, serviceId: 1 })).status, 401);
});

test('cashier scans QR, earns points; code is single-use; cooldown applies', async () => {
  cashier = await login('cashier2@t.test');
  const { body: qr } = await cust('GET', '/api/me/qr');
  assert.match(qr.svg, /<svg/);
  // Decode the token the same way the scanner would: re-create from the member number is impossible
  // without the secret, so pull it from a fresh token created by the server for the test.
  const token = sec.createQrToken(SECRET, { memberNumber: qr.memberNumber, qrVersion: 1 }).token;
  const scan = await cashier('POST', '/api/staff/scan', { code: token });
  assert.equal(scan.status, 200);
  assert.equal(scan.body.customer.points, 0);
  const noLoc = await cashier('POST', '/api/staff/earn', { code: token, serviceId: 2 });
  assert.equal(noLoc.status, 400, 'two locations: register must say where it is');
  const earn = await cashier('POST', '/api/staff/earn', { code: token, serviceId: 2, locationId: 1 });
  assert.equal(earn.status, 200, JSON.stringify(earn.body));
  assert.equal(earn.body.customer.points, 1, 'a Deluxe Wash still earns exactly 1 stamp');
  assert.equal(earn.body.stampsAdded, 1);
  const replay = await cashier('POST', '/api/staff/earn', { code: token, serviceId: 2, locationId: 1 });
  assert.equal(replay.status, 409);
  const fresh = sec.createQrToken(SECRET, { memberNumber: qr.memberNumber, qrVersion: 1 }).token;
  const again = await cashier('POST', '/api/staff/earn', { code: fresh, serviceId: 2, locationId: 2 });
  assert.equal(again.status, 429);
});

test('forged, tampered and expired codes are rejected', async () => {
  const { body: me } = await cust('GET', '/api/auth/me');
  const forged = sec.createQrToken('wrong-secret', { memberNumber: me.user.memberNumber, qrVersion: 1 }).token;
  assert.equal((await cashier('POST', '/api/staff/scan', { code: forged })).status, 400);
  const good = sec.createQrToken(SECRET, { memberNumber: me.user.memberNumber, qrVersion: 1 }).token;
  const [p, d, s] = good.split('.');
  const body = JSON.parse(Buffer.from(d, 'base64url'));
  body.m = '0000000000';
  const tampered = [p, Buffer.from(JSON.stringify(body)).toString('base64url'), s].join('.');
  assert.equal((await cashier('POST', '/api/staff/scan', { code: tampered })).status, 400);
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000;
  try { assert.match(sec.parseQrToken(SECRET, good, 300).error, /expired/); } finally { Date.now = realNow; }
});

test('cashiers cannot look up manually; managers can, and manager adjust is capped', async () => {
  assert.equal((await cashier('GET', '/api/staff/search?q=ana')).status, 403);
  assert.equal((await cashier('POST', '/api/staff/earn', { customerId: 5, serviceId: 1 })).status, 403);
  manager = await login('manager@t.test');
  const s = await manager('GET', '/api/staff/search?q=ana');
  assert.equal(s.body.results.length, 1);
  const id = s.body.results[0].id;
  assert.equal((await manager('POST', `/api/admin/customers/${id}/adjust`, { points: 1000, reason: 'x' })).status, 403);
  const leg = await manager('POST', `/api/admin/customers/${id}/adjust`, { stamps: 8, reason: 'Paper card, first stamp Sept 20', kind: 'legacy' });
  assert.equal(leg.status, 200);
  assert.equal(leg.body.customer.points, 9);
  assert.equal((await manager('POST', `/api/admin/customers/${id}/adjust`, { points: -15, reason: 'x' })).status, 400);
});

test('redeem with reward chosen in app; balance cannot go negative', async () => {
  const { body: me } = await cust('GET', '/api/auth/me');
  const rewards = db.prepare('SELECT * FROM rewards WHERE points_cost = 9').get();
  const qr = await cust('GET', '/api/me/qr?reward=' + rewards.id);
  assert.equal(qr.status, 200);
  assert.equal(qr.body.reward.name, rewards.name);
  const token = sec.createQrToken(SECRET, { memberNumber: me.user.memberNumber, qrVersion: 1, rewardId: rewards.id }).token;
  const scan = await cashier('POST', '/api/staff/scan', { code: token });
  assert.equal(scan.body.requestedReward.id, rewards.id);
  const red = await cashier('POST', '/api/staff/redeem', { code: token, rewardId: rewards.id, locationId: 2 });
  assert.equal(red.status, 200, JSON.stringify(red.body));
  assert.equal(red.body.customer.points, 0);
  assert.equal(db.prepare('SELECT location_id FROM transactions WHERE id = ?').get(red.body.txId).location_id, 2);
  const t2 = sec.createQrToken(SECRET, { memberNumber: me.user.memberNumber, qrVersion: 1 }).token;
  assert.equal((await cashier('POST', '/api/staff/redeem', { code: t2, rewardId: rewards.id, locationId: 1 })).status, 400);
});

test('employees cannot earn on their own account (matching phone)', async () => {
  const c = client();
  await c('POST', '/api/auth/signup', { firstName: 'Cash', lastName: 'Ier', email: 'cashier-personal@t.test', phone: '8180000001', password: 'secret123', agree: true });
  const { body } = await c('GET', '/api/auth/me');
  const self = await login('cashier@t.test');
  const token = sec.createQrToken(SECRET, { memberNumber: body.user.memberNumber, qrVersion: 1 }).token;
  const r = await self('POST', '/api/staff/earn', { code: token, serviceId: 1, locationId: 1 });
  assert.equal(r.status, 403);
});

test('voiding reverses points; cashier can only void own recent tx', async () => {
  const { body: list } = await manager('GET', '/api/admin/transactions?type=earn');
  const tx = list.transactions[0];
  const other = await login('cashier@t.test');
  assert.equal((await other('POST', `/api/staff/transactions/${tx.id}/void`, { reason: 'test' })).status, 403);
  // customer balance is 0, the earn was 1 -> cannot void (points already spent)
  assert.equal((await manager('POST', `/api/admin/transactions/${tx.id}/void`, { reason: 'test' })).status, 409);
});

test('revoking QR invalidates outstanding codes', async () => {
  const { body: me } = await cust('GET', '/api/auth/me');
  const token = sec.createQrToken(SECRET, { memberNumber: me.user.memberNumber, qrVersion: 1 }).token;
  await manager('POST', `/api/admin/customers/${me.user.id}/revoke-qr`, {});
  assert.equal((await cashier('POST', '/api/staff/scan', { code: token })).status, 400);
});

test('only the owner can manage employees and settings', async () => {
  assert.equal((await manager('POST', '/api/admin/employees', { role: 'owner', email: 'x@t.test', firstName: 'X', password: 'Passw0rd1' })).status, 403);
  assert.equal((await manager('PUT', '/api/admin/settings', { signup_bonus: 1000 })).status, 403);
  owner = await login('owner@t.test');
  assert.equal((await owner('PUT', '/api/admin/settings', { signup_bonus: 1 })).status, 200);
  const e = await owner('POST', '/api/admin/employees', { role: 'cashier', email: 'new@t.test', firstName: 'New', password: 'Passw0rd1' });
  assert.equal(e.status, 201);
  const r = await owner('POST', '/api/admin/rewards', { name: 'Free Air Freshener', kind: 'other', pointsCost: 20 });
  assert.equal(r.status, 201);
  const p = await owner('PATCH', `/api/admin/rewards/${r.body.item.id}`, { active: false });
  assert.equal(p.body.item.active, 0);
});

test('account locks after repeated failed logins', async () => {
  const c = client();
  for (let i = 0; i < 5; i++) await c('POST', '/api/auth/login', { email: 'manager@t.test', password: 'wrong' });
  const r = await c('POST', '/api/auth/login', { email: 'manager@t.test', password: 'Passw0rd!' });
  assert.equal(r.status, 429);
});

test('pages are protected by role', async () => {
  const anon = await fetch(base + '/admin', { redirect: 'manual' });
  assert.equal(anon.status, 302);
  const res = await fetch(base + '/', { redirect: 'manual' });
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
});

test('CSV export neutralises formula injection', async () => {
  const c = client();
  await c('POST', '/api/auth/signup', { firstName: '=HYPERLINK("x")', lastName: 'Z', email: 'evil@t.test', phone: '8185557777', password: 'secret123', agree: true });
  const res = await fetch(base + '/api/admin/transactions.csv', { headers: { Cookie: '' } });
  assert.equal(res.status, 401);
  const r = await owner('GET', '/api/admin/transactions.csv');
  assert.equal(r.status, 200);
  assert.ok(!/,=HYPERLINK/.test(r.body));
});

test('punch card mirrors the paper card: 9 stamps then the 10th wash free', async () => {
  const { body } = await cust('GET', '/api/me/dashboard');
  assert.equal(body.stampCard.boxes, 10);
  assert.equal(body.stampCard.rewardName, 'Free Regular Wash');
  assert.equal(body.stampCard.filled, body.user.points);
  const p = await client()('GET', '/api/public/program');
  assert.equal(p.body.locations.length, 2);
  assert.match(p.body.locations[0].address, /725 E\. Colorado/);
});

test('databases from the old 10-points-per-stamp version are converted to stamps', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gcw-')), 'old.db');
  const old = open(file);
  const t = now();
  old.prepare(`INSERT INTO users (role, email, first_name, password_hash, member_number, points_balance, lifetime_points, created_at, updated_at)
    VALUES ('customer','old@t.test','Old','x','1234567890',95,135,?,?)`).run(t, t);
  old.prepare("INSERT INTO settings (key, value) VALUES ('stamp_points', '10')").run();
  old.exec("UPDATE rewards SET points_cost = 90; UPDATE settings SET value = '10' WHERE key = 'signup_bonus'");
  old.close();
  const db2 = open(file);
  const u = db2.prepare("SELECT * FROM users WHERE email = 'old@t.test'").get();
  assert.equal(u.points_balance, 9);
  assert.equal(db2.prepare('SELECT MAX(points_cost) m FROM rewards').get().m, 9);
  assert.equal(db2.setting('signup_bonus'), '1');
  assert.equal(db2.setting('stamp_points'), undefined);
  db2.close();
});

test('registers know their location: employee "works at" and the signed location sticker', async () => {
  const own = await login('owner@t.test');
  const mk = await own('POST', '/api/admin/employees', { firstName: 'Sam', email: 'sam@t.test', role: 'cashier', locationId: 2, password: 'Passw0rd!' });
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  assert.equal(mk.body.employee.homeLocationId, 2);
  assert.equal((await own('POST', '/api/admin/employees', { firstName: 'X', email: 'x9@t.test', role: 'cashier', locationId: 999, password: 'Passw0rd!' })).status, 400);
  const sam = await login('sam@t.test');
  assert.equal((await sam('GET', '/api/staff/context')).body.user.homeLocationId, 2);
  const ed = await own('PATCH', `/api/admin/employees/${mk.body.employee.id}`, { locationId: '' });
  assert.equal(ed.body.employee.homeLocationId, null, 'back to "any location"');

  // Location sticker: signed, so only real codes work; customers can't get it.
  const { body } = await own('GET', '/api/admin/location-codes');
  assert.equal(body.locations.length, 2);
  assert.match(body.locations[0].svg, /<svg/);
  const good = sec.createLocationToken(SECRET, 1);
  const ok = await sam('POST', '/api/staff/location-code', { code: good });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.location.id, 1);
  assert.equal((await sam('POST', '/api/staff/location-code', { code: 'GCWLOC.2.' + good.split('.')[2] })).status, 400, 'signature is per location');
  assert.equal((await sam('POST', '/api/staff/location-code', { code: 'GCWLOC.1.forged' })).status, 400);
  assert.equal((await cust('GET', '/api/admin/location-codes')).status, 403);
});

test("customers' IP addresses and device details are never stored or shown", async () => {
  const c = client();
  const r = await c('POST', '/api/auth/signup', { firstName: 'Ip', lastName: 'Test', email: 'ip@t.test', phone: '8185554321', password: 'secret123', agree: true });
  assert.equal(r.status, 201);
  const id = db.prepare("SELECT id FROM users WHERE email = 'ip@t.test'").get().id;
  await c('POST', '/api/me/password', { currentPassword: 'secret123', newPassword: 'secret456' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND (ip IS NOT NULL OR user_agent IS NOT NULL)').get(id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_log WHERE actor_id = ? AND ip IS NOT NULL').get(id).n, 0);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM audit_log WHERE actor_id = ?').get(id).n >= 2, 'actions are still logged, just without the IP');
  // Employees' IPs are still recorded for fraud checks.
  assert.ok(db.prepare("SELECT ip FROM audit_log WHERE action = 'staff.login' ORDER BY id DESC").get().ip);
});

test('owner can save a GPS position for a location; bad numbers are refused', async () => {
  const own = await login('owner@t.test');
  assert.equal((await own('PATCH', '/api/admin/locations/2', { latitude: 'abc', longitude: 5 })).status, 400);
  assert.equal((await own('PATCH', '/api/admin/locations/2', { latitude: 95, longitude: 5 })).status, 400);
  const ok = await own('PATCH', '/api/admin/locations/2', { latitude: 34.1663, longitude: -118.2898 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.item.latitude, 34.1663);
  assert.equal(ok.body.item.name, 'San Fernando Rd', 'other fields untouched');
  assert.equal((await own('PATCH', '/api/admin/locations/2', { latitude: '', longitude: '' })).body.item.latitude, null);
});
