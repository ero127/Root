'use strict';
process.env.TZ = 'America/Los_Angeles';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const forge = require('node-forge');
const { open, now, addMonths } = require('../server/db');
const { createLedger } = require('../server/stamps');
const { createApp } = require('../server/app');
const sec = require('../server/security');

const SECRET = 'wallet-test-secret-'.padEnd(48, 'x');
const DAY = 24 * 60 * 60 * 1000;

function customer(db, email, phone) {
  const t = now();
  const member = String(1000000000 + Math.floor(Math.random() * 8e9));
  const { lastInsertRowid } = db.prepare(`INSERT INTO users (role, email, phone, first_name, last_name, password_hash, member_number, created_at, updated_at)
    VALUES ('customer',?,?,?,?,?,?,?,?)`).run(email, phone, 'Cus', 'Tomer', sec.hashPassword('Passw0rd!'), member, t, t);
  return Number(lastInsertRowid);
}
const tx = (db, cid, type, points, t) => Number(db.prepare(`INSERT INTO transactions (customer_id, type, points, description, method, created_at)
  VALUES (?,?,?,?,'system',?)`).run(cid, type, points, type, t).lastInsertRowid);
const balance = (db, id) => db.prepare('SELECT points_balance FROM users WHERE id = ?').get(id).points_balance;

test('each stamp expires 12 months after it was earned; free washes use the oldest first', () => {
  const db = open(':memory:');
  const L = createLedger(db);
  const cid = customer(db, 'a@t.test', '8185550001');
  const jan = new Date('2025-01-15T12:00:00').getTime();
  const jun = new Date('2025-06-10T12:00:00').getTime();
  db.tx(() => {
    L.add(cid, 3, tx(db, cid, 'earn', 3, jan), jan);
    L.add(cid, 2, tx(db, cid, 'earn', 2, jun), jun);
  });
  assert.equal(balance(db, cid), 5);
  assert.equal(L.summary(cid).nextExpiry.at, addMonths(jan, 12));
  assert.equal(L.summary(cid).nextExpiry.count, 3);

  // A day before the 12 months are up nothing goes; on the day, January's 3 stamps go.
  assert.deepEqual(db.tx(() => L.expireDue(cid, addMonths(jan, 12) - DAY)), []);
  assert.deepEqual(db.tx(() => L.expireDue(cid, addMonths(jan, 12))), [cid]);
  assert.equal(balance(db, cid), 2);
  const exp = db.prepare("SELECT * FROM transactions WHERE type = 'expire'").get();
  assert.equal(exp.points, -3);
  assert.match(exp.description, /3 stamps expired \(oldest earned Jan 15, 2025\)/);
  assert.ok(L.reverse(exp), 'expired stamps cannot be voided');

  // Using stamps takes the oldest first.
  const aug = new Date('2025-08-01T12:00:00').getTime();
  db.tx(() => L.add(cid, 1, tx(db, cid, 'earn', 1, aug), aug));
  const red = tx(db, cid, 'redeem', -2, aug);
  assert.equal(db.tx(() => L.use(cid, 2, red, aug)), true);
  assert.deepEqual(L.summary(cid).stamps.map((s) => s.earnedAt), [aug]);
  assert.equal(db.tx(() => L.use(cid, 5, red, aug)), false, 'not enough stamps');

  // Voiding the free wash gives back exactly those stamps, with their old dates.
  assert.equal(db.tx(() => L.reverse(db.prepare('SELECT * FROM transactions WHERE id = ?').get(red), aug)), null);
  assert.equal(balance(db, cid), 3);
  assert.deepEqual(L.summary(cid).stamps.map((s) => s.earnedAt), [jun, jun, aug]);

  // A visit whose stamp was already used can't be voided.
  const used = tx(db, cid, 'redeem', -1, aug);
  db.tx(() => L.use(cid, 1, used, aug));
  const junTx = db.prepare("SELECT * FROM transactions WHERE type = 'earn' AND created_at = ?").get(jun);
  assert.match(db.tx(() => L.reverse(junTx, aug)), /already used/);
});

test('stamp expiry can be turned off in settings', () => {
  const db = open(':memory:');
  const L = createLedger(db);
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'stamp_expiry_months'").run();
  const cid = customer(db, 'b@t.test', '8185550002');
  db.tx(() => L.add(cid, 2, tx(db, cid, 'earn', 2, now()), now()));
  assert.deepEqual(db.tx(() => L.expireDue(null, now() + 10 * 365 * DAY)), []);
  assert.equal(L.summary(cid).nextExpiry, null);
});

test('addMonths keeps the day and clamps to month end', () => {
  assert.equal(new Date(addMonths(new Date('2025-03-31T10:00:00').getTime(), 11)).getDate(), 28); // Mar 31 + 11 months = Feb 28, 2026
});

// ---------- wallet ----------
function selfSigned(cn, issuer) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '0' + crypto.randomBytes(8).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - DAY);
  cert.validity.notAfter = new Date(Date.now() + 365 * DAY);
  cert.setSubject([{ name: 'commonName', value: cn }]);
  cert.setIssuer([{ name: 'commonName', value: issuer ? issuer.cn : cn }]);
  if (!issuer) cert.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, digitalSignature: true }]);
  cert.sign(issuer ? issuer.key : keys.privateKey, forge.md.sha256.create());
  return { cn, key: keys.privateKey, cert, certPem: forge.pki.certificateToPem(cert), keyPem: forge.pki.privateKeyToPem(keys.privateKey) };
}
function unzip(buf) {
  const files = {}; let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18); const nlen = buf.readUInt16LE(p + 26); const xlen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nlen).toString();
    files[name] = buf.subarray(p + 30 + nlen + xlen, p + 30 + nlen + xlen + size);
    p += 30 + nlen + xlen + size;
  }
  return files;
}

test('wallet cards: Apple pass is signed, Google link is signed, wallet code earns but cannot redeem', async () => {
  const db = open(':memory:');
  const wwdr = selfSigned('Test WWDR');
  const passCert = selfSigned('Pass Type ID: pass.test.rewards', wwdr);
  const { privateKey: gKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const gKeyPem = gKey.export({ type: 'pkcs8', format: 'pem' });
  const env = {
    APPLE_PASS_TYPE_ID: 'pass.test.rewards', APPLE_TEAM_ID: 'TEAM123456',
    APPLE_PASS_CERT: passCert.certPem, APPLE_PASS_KEY: passCert.keyPem, APPLE_WWDR_CERT: wwdr.certPem,
    GOOGLE_WALLET_ISSUER_ID: '3388000000012345678',
    GOOGLE_WALLET_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'wallet@test.iam.gserviceaccount.com', private_key: gKeyPem }),
  };
  const t = now();
  db.prepare(`INSERT INTO users (role, email, first_name, last_name, password_hash, created_at, updated_at) VALUES ('cashier','c@t.test','Cash','Ier',?,?,?)`)
    .run(sec.hashPassword('Passw0rd!'), t, t);
  db.prepare(`INSERT INTO users (role, email, first_name, last_name, password_hash, created_at, updated_at) VALUES ('manager','m@t.test','Man','Ager',?,?,?)`)
    .run(sec.hashPassword('Passw0rd!'), t, t);
  const quiet = { error() {}, log() {}, warn() {} };
  const app = createApp({ db, qrSecret: SECRET, publicUrl: 'https://rewards.example.com', walletEnv: env, log: quiet });
  app.locals.wallet.sync = () => {}; // no network calls to Apple/Google in tests
  let server; await new Promise((r) => { server = app.listen(0, r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const mk = () => { let cookie = ''; return async (method, p, body, headers = {}) => {
      const h = { 'X-Requested-With': 'GCWRewards', ...headers };
      if (cookie) h.Cookie = cookie;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const res = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return res;
    }; };
    const cust = mk();
    const su = await (await cust('POST', '/api/auth/signup', { firstName: 'Wal', lastName: 'Let', email: 'w@t.test', phone: '8185557777', password: 'secret123', agree: true })).json();
    const member = su.user.memberNumber;
    const dash = await (await cust('GET', '/api/me/dashboard')).json();
    assert.deepEqual(dash.wallet, { apple: true, google: true });
    assert.equal(dash.program.stampExpiryMonths, 12);

    db.prepare('UPDATE locations SET latitude = 34.1466, longitude = -118.2441 WHERE id = 1').run();
    // Apple: a real zip with a manifest of SHA-1s and a PKCS#7 signature over the manifest.
    const ar = await cust('GET', '/api/me/wallet/apple');
    assert.equal(ar.status, 200);
    assert.equal(ar.headers.get('content-type'), 'application/vnd.apple.pkpass');
    const files = unzip(Buffer.from(await ar.arrayBuffer()));
    for (const f of ['pass.json', 'manifest.json', 'signature', 'icon.png', 'icon@2x.png', 'logo.png']) assert.ok(files[f], f);
    const manifest = JSON.parse(files['manifest.json']);
    for (const [name, sha] of Object.entries(manifest)) assert.equal(crypto.createHash('sha1').update(files[name]).digest('hex'), sha, name);
    const pass = JSON.parse(files['pass.json']);
    assert.equal(pass.serialNumber, member);
    assert.equal(pass.webServiceURL, 'https://rewards.example.com/wallet');
    assert.match(pass.barcodes[0].message, /^GCW2\./);
    assert.match(JSON.stringify(pass), /good for 12 months/);
    assert.equal(pass.locations.length, 1, 'only car washes with a GPS position');
    assert.equal(pass.locations[0].latitude, 34.1466);
    assert.match(pass.locations[0].relevantText, /Only 9 more stamps to your free wash/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkpass-'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), files['manifest.json']);
    fs.writeFileSync(path.join(dir, 'signature'), files.signature);
    fs.writeFileSync(path.join(dir, 'ca.pem'), wwdr.certPem);
    execFileSync('openssl', ['smime', '-verify', '-binary', '-inform', 'DER', '-in', path.join(dir, 'signature'),
      '-content', path.join(dir, 'manifest.json'), '-CAfile', path.join(dir, 'ca.pem'), '-purpose', 'any', '-out', '/dev/null'], { stdio: 'pipe' });
    fs.rmSync(dir, { recursive: true });

    // Google: redirect to a save link whose JWT verifies with the service account key.
    const gr = await cust('GET', '/api/me/wallet/google');
    assert.equal(gr.status, 302);
    const jwt = gr.headers.get('location').replace('https://pay.google.com/gp/v/save/', '');
    const [h, b, s] = jwt.split('.');
    assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${b}`), gKey, Buffer.from(s, 'base64url')));
    const claims = JSON.parse(Buffer.from(b, 'base64url'));
    assert.equal(claims.payload.loyaltyObjects[0].id, `3388000000012345678.member_${member}`);

    // Apple update service: wrong token refused, right token registers and serves the pass.
    const regPath = `/wallet/v1/devices/dev1/registrations/pass.test.rewards/${member}`;
    assert.equal((await fetch(base + regPath, { method: 'POST', headers: { Authorization: 'ApplePass nope', 'Content-Type': 'application/json' }, body: '{"pushToken":"abcdef0123456789"}' })).status, 401);
    const auth = 'ApplePass ' + sec.walletAuthToken(SECRET, member);
    assert.equal((await fetch(base + regPath, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: '{"pushToken":"abcdef0123456789"}' })).status, 201);
    const list = await fetch(base + '/wallet/v1/devices/dev1/registrations/pass.test.rewards');
    assert.deepEqual((await list.json()).serialNumbers, [member]);
    assert.equal((await fetch(base + `/wallet/v1/passes/pass.test.rewards/${member}`, { headers: { Authorization: auth } })).status, 200);

    // The wallet code adds a stamp, but a free wash needs the live code from the rewards page.
    const cashier = mk();
    await cashier('POST', '/api/auth/login', { email: 'c@t.test', password: 'Passw0rd!' });
    const code = pass.barcodes[0].message;
    const earn = await (await cashier('POST', '/api/staff/earn', { code, serviceId: 1, locationId: 1 })).json();
    assert.equal(earn.customer.points, 1, JSON.stringify(earn));
    assert.equal(db.prepare("SELECT method FROM transactions WHERE type = 'earn'").get().method, 'wallet');
    const cid = db.prepare('SELECT id FROM users WHERE member_number = ?').get(member).id;
    db.tx(() => app.locals.ledger.add(cid, 8, tx(db, cid, 'adjust', 8, now()), now()));
    const red = await cashier('POST', '/api/staff/redeem', { code, rewardId: 1, locationId: 1 });
    assert.equal(red.status, 403);
    assert.match((await red.json()).error, /live code/);
    const tamper = await cashier('POST', '/api/staff/scan', { code: code.slice(0, -2) + 'xx' });
    assert.equal(tamper.status, 400);

    // Revoking the QR code replaces the wallet code too.
    const mgr = mk();
    await mgr('POST', '/api/auth/login', { email: 'm@t.test', password: 'Passw0rd!' });
    assert.equal((await mgr('POST', `/api/admin/customers/${cid}/revoke-qr`, {})).status, 200);
    const old = await cashier('POST', '/api/staff/scan', { code });
    assert.equal(old.status, 400);
    assert.match((await old.json()).error, /replaced/);
  } finally {
    server.close();
  }
});

test('wallet buttons stay hidden until keys are set', async () => {
  const db = open(':memory:');
  const app = createApp({ db, qrSecret: SECRET, walletEnv: {}, log: { error() {} } });
  const w = app.locals.wallet;
  assert.equal(w.apple.enabled, false);
  assert.ok(w.apple.missing.includes('Pass Type ID'));
  assert.equal(w.google.enabled, false);
});

test('owner connects Google Wallet by uploading the key file in Admin; the key never comes back', async () => {
  const db = open(':memory:');
  const t = now();
  for (const [role, email] of [['owner', 'o@t.test'], ['manager', 'm@t.test']]) {
    db.prepare('INSERT INTO users (role, email, first_name, last_name, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(role, email, role, 'X', sec.hashPassword('Passw0rd!'), t, t);
  }
  const app = createApp({ db, qrSecret: SECRET, publicUrl: 'https://rewards.example.com', walletEnv: {}, log: { error() {}, warn() {}, log() {} } });
  app.locals.wallet.sync = () => {};
  let server; await new Promise((r) => { server = app.listen(0, r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  try {
    const mk = () => { let cookie = ''; return async (method, p, body) => {
      const h = { 'X-Requested-With': 'GCWRewards' }; if (cookie) h.Cookie = cookie;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const res = await realFetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
      return { status: res.status, body: json, headers: res.headers };
    }; };
    const owner = mk(); await owner('POST', '/api/auth/login', { email: 'o@t.test', password: 'Passw0rd!' });
    const mgr = mk(); await mgr('POST', '/api/auth/login', { email: 'm@t.test', password: 'Passw0rd!' });
    assert.equal((await owner('GET', '/api/admin/wallet')).body.google.enabled, false);

    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const keyFile = JSON.stringify({ type: 'service_account', project_id: 'p', private_key_id: 'abc', private_key: pem, client_email: 'rewards-wallet@p.iam.gserviceaccount.com' });

    assert.equal((await mgr('PUT', '/api/admin/wallet/google', { issuerId: '3388000000012345678', serviceAccountJson: keyFile })).status, 403, 'owner only');
    assert.equal((await owner('PUT', '/api/admin/wallet/google', { issuerId: 'abc' })).status, 400);
    assert.equal((await owner('PUT', '/api/admin/wallet/google', { serviceAccountJson: '{"type":"user"}' })).status, 400);
    assert.equal((await owner('PUT', '/api/admin/wallet/google', { serviceAccountJson: 'not json' })).status, 400);
    const bad = JSON.stringify({ ...JSON.parse(keyFile), private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n' });
    assert.equal((await owner('PUT', '/api/admin/wallet/google', { serviceAccountJson: bad })).status, 400);

    const ok = await owner('PUT', '/api/admin/wallet/google', { issuerId: '3388000000012345678', serviceAccountJson: keyFile });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.google.enabled, true);
    assert.equal(ok.body.google.serviceAccountEmail, 'rewards-wallet@p.iam.gserviceaccount.com');
    for (const p of ['/api/admin/wallet', '/api/admin/settings', '/api/admin/audit']) {
      assert.doesNotMatch(JSON.stringify((await owner('GET', p)).body), /PRIVATE KEY/, p + ' must not reveal the key');
    }

    // The test button asks Google for a token with the key (Google is faked here).
    globalThis.fetch = async (url, opts) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
        const assertion = new URLSearchParams(opts.body).get('assertion');
        const [h, b, s] = assertion.split('.');
        const good = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${b}`), privateKey, Buffer.from(s, 'base64url'));
        return new Response(JSON.stringify(good ? { access_token: 'tok', expires_in: 3600 } : { error: 'invalid_grant' }), { status: good ? 200 : 400 });
      }
      return realFetch(url, opts);
    };
    assert.equal((await owner('POST', '/api/admin/wallet/google/test', {})).status, 200);
    globalThis.fetch = async (url, opts) => (String(url).startsWith('https://oauth2') ? new Response('{}', { status: 400 }) : realFetch(url, opts));
    const refused = await owner('POST', '/api/admin/wallet/google/test', {});
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /Google refused/);
    globalThis.fetch = realFetch;

    // Customers now get the Google button, and the save link is signed with the uploaded key.
    const cust = mk();
    await cust('POST', '/api/auth/signup', { firstName: 'G', lastName: 'W', email: 'g@t.test', phone: '8185551212', password: 'secret123', agree: true });
    assert.equal((await cust('GET', '/api/me/dashboard')).body.wallet.google, true);
    const save = await cust('GET', '/api/me/wallet/google');
    assert.equal(save.status, 302);
    const [h, b, s] = save.headers.get('location').split('/save/')[1].split('.');
    assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${b}`), privateKey, Buffer.from(s, 'base64url')));

    // Survives a restart (stored on the server), and can be disconnected.
    const app2 = createApp({ db, qrSecret: SECRET, publicUrl: 'https://rewards.example.com', walletEnv: {}, log: { error() {} } });
    assert.equal(app2.locals.wallet.google.enabled, true);
    assert.equal((await owner('DELETE', '/api/admin/wallet/google')).body.google.enabled, false);
    assert.equal((await cust('GET', '/api/me/dashboard')).body.wallet.google, false);
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }
});

test('owner connects Apple Wallet from Admin: the site makes the request file, the owner uploads pass.cer', async () => {
  const db = open(':memory:');
  const t = now();
  for (const [role, email] of [['owner', 'o@t.test'], ['manager', 'm@t.test']]) {
    db.prepare('INSERT INTO users (role, email, first_name, last_name, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(role, email, role, 'X', sec.hashPassword('Passw0rd!'), t, t);
  }
  const quiet = { error() {}, warn() {}, log() {} };
  const app = createApp({ db, qrSecret: SECRET, publicUrl: 'https://rewards.example.com', walletEnv: {}, log: quiet });
  app.locals.wallet.sync = () => {};
  let server; await new Promise((r) => { server = app.listen(0, r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const wwdr = selfSigned('Apple Worldwide Developer Relations Certification Authority');
  const otherCa = selfSigned('Someone Else CA');
  const wwdrDer = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(wwdr.cert)).getBytes(), 'binary');
  let appleOnline = false;
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('https://www.apple.com/')) return appleOnline ? new Response(wwdrDer) : new Response('down', { status: 503 });
    return realFetch(url, opts);
  };
  // What Apple does with the request file: a certificate for the same public key, naming the Pass Type ID and Team ID.
  const appleSigns = (csrPem, { uid = 'pass.com.glendalecarwash.rewards', ca = wwdr } = {}) => {
    const csr = forge.pki.certificationRequestFromPem(csrPem);
    assert.ok(csr.verify(), 'request file is self-signed');
    const c = forge.pki.createCertificate();
    c.publicKey = csr.publicKey; c.serialNumber = '01' + crypto.randomBytes(6).toString('hex');
    c.validity.notBefore = new Date(Date.now() - DAY); c.validity.notAfter = new Date(Date.now() + 365 * DAY);
    const subj = [{ name: 'commonName', value: 'Pass Type ID: ' + uid }, { shortName: 'OU', value: 'ABCDE12345' }];
    if (uid) subj.unshift({ type: '0.9.2342.19200300.100.1.1', value: uid });
    c.setSubject(subj); c.setIssuer([{ name: 'commonName', value: ca.cn }]);
    c.sign(ca.key, forge.md.sha256.create());
    return Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(c)).getBytes(), 'binary').toString('base64'); // a .cer file
  };
  const b64 = (pem) => Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(forge.pki.certificateFromPem(pem))).getBytes(), 'binary').toString('base64');
  try {
    const mk = () => { let cookie = ''; return async (method, p, body) => {
      const h = { 'X-Requested-With': 'GCWRewards' }; if (cookie) h.Cookie = cookie;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const res = await realFetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const buf = Buffer.from(await res.arrayBuffer()); let json; try { json = JSON.parse(buf.toString()); } catch { json = buf; }
      return { status: res.status, body: json, headers: res.headers };
    }; };
    const owner = mk(); await owner('POST', '/api/auth/login', { email: 'o@t.test', password: 'Passw0rd!' });
    const mgr = mk(); await mgr('POST', '/api/auth/login', { email: 'm@t.test', password: 'Passw0rd!' });
    assert.equal((await owner('GET', '/api/admin/wallet')).body.apple.enabled, false);
    assert.equal((await mgr('POST', '/api/admin/wallet/apple/request', {})).status, 403, 'owner only');

    // A certificate from some other request is refused.
    const stranger = forge.pki.createCertificationRequest();
    const sk = forge.pki.rsa.generateKeyPair(1024); stranger.publicKey = sk.publicKey; stranger.sign(sk.privateKey);
    assert.equal((await owner('PUT', '/api/admin/wallet/apple', { certificate: appleSigns(forge.pki.certificationRequestToPem(stranger)) })).status, 400);

    const req1 = await owner('POST', '/api/admin/wallet/apple/request', {});
    assert.equal(req1.status, 200);
    assert.match(req1.body.csr, /BEGIN CERTIFICATE REQUEST/);
    assert.match(req1.body.fileName, /\.certSigningRequest$/);
    const req2 = await owner('POST', '/api/admin/wallet/apple/request', {});
    assert.equal(forge.pki.certificationRequestFromPem(req2.body.csr).publicKey.n.toString(16),
      forge.pki.certificationRequestFromPem(req1.body.csr).publicKey.n.toString(16), 'downloading again gives the same key');

    assert.equal((await owner('PUT', '/api/admin/wallet/apple', { certificate: 'bm90IGEgY2VydA==' })).status, 400);
    const notPass = await owner('PUT', '/api/admin/wallet/apple', { certificate: appleSigns(req1.body.csr, { uid: null }) });
    assert.equal(notPass.status, 400); assert.match(notPass.body.error, /Pass Type ID certificate/);

    // Apple's site is unreachable: the certificate is kept and the page asks for the WWDR file.
    const passCer = appleSigns(req1.body.csr);
    const up = await owner('PUT', '/api/admin/wallet/apple', { certificate: passCer });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.apple.passTypeId, 'pass.com.glendalecarwash.rewards');
    assert.equal(up.body.apple.teamId, 'ABCDE12345');
    assert.equal(up.body.apple.needsWwdr, true);
    assert.equal(up.body.apple.enabled, false);
    assert.equal((await owner('PUT', '/api/admin/wallet/apple/wwdr', { certificate: b64(otherCa.certPem) })).status, 400, 'wrong CA refused');
    const w = await owner('PUT', '/api/admin/wallet/apple/wwdr', { certificate: b64(wwdr.certPem) });
    assert.equal(w.status, 200); assert.equal(w.body.apple.enabled, true);
    const tested = await owner('POST', '/api/admin/wallet/apple/test', {});
    assert.equal(tested.status, 200); assert.ok(tested.body.certExpires > Date.now());
    for (const p of ['/api/admin/wallet', '/api/admin/settings', '/api/admin/audit']) {
      assert.doesNotMatch(JSON.stringify((await owner('GET', p)).body), /PRIVATE KEY/, p + ' must not reveal the key');
    }

    // Customers get a pass signed with the server-made key, verifiable up to the WWDR certificate.
    const cust = mk();
    await cust('POST', '/api/auth/signup', { firstName: 'A', lastName: 'W', email: 'a@t.test', phone: '8185551313', password: 'secret123', agree: true });
    assert.equal((await cust('GET', '/api/me/dashboard')).body.wallet.apple, true);
    const pk = await cust('GET', '/api/me/wallet/apple');
    assert.equal(pk.status, 200);
    const files = unzip(pk.body);
    assert.equal(JSON.parse(files['pass.json']).passTypeIdentifier, 'pass.com.glendalecarwash.rewards');
    assert.equal(JSON.parse(files['pass.json']).teamIdentifier, 'ABCDE12345');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkpass-'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), files['manifest.json']);
    fs.writeFileSync(path.join(dir, 'signature'), files.signature);
    fs.writeFileSync(path.join(dir, 'ca.pem'), wwdr.certPem);
    execFileSync('openssl', ['smime', '-verify', '-binary', '-inform', 'DER', '-in', path.join(dir, 'signature'),
      '-content', path.join(dir, 'manifest.json'), '-CAfile', path.join(dir, 'ca.pem'), '-purpose', 'any', '-out', '/dev/null'], { stdio: 'pipe' });
    fs.rmSync(dir, { recursive: true });

    // Survives a restart; disconnect removes it.
    assert.equal(createApp({ db, qrSecret: SECRET, publicUrl: 'https://rewards.example.com', walletEnv: {}, log: quiet }).locals.wallet.apple.enabled, true);
    assert.equal((await owner('DELETE', '/api/admin/wallet/apple')).body.apple.enabled, false);
    assert.equal((await cust('GET', '/api/me/dashboard')).body.wallet.apple, false);

    // When apple.com is reachable, the WWDR certificate is fetched automatically: one upload is enough.
    appleOnline = true;
    const req3 = await owner('POST', '/api/admin/wallet/apple/request', {});
    const up2 = await owner('PUT', '/api/admin/wallet/apple', { certificate: appleSigns(req3.body.csr) });
    assert.equal(up2.status, 200); assert.equal(up2.body.apple.enabled, true); assert.equal(up2.body.apple.needsWwdr, false);
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }
});
