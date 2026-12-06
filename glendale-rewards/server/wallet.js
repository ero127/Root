'use strict';
// Phone wallet cards: Apple Wallet (.pkpass) and Google Wallet (loyalty card).
// Both are optional and turn on when their keys are set (see README, "Phone wallet cards").
// Cards update themselves when a customer's stamps change.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const http2 = require('node:http2');
const crypto = require('node:crypto');
const forge = require('node-forge');

const ASSETS = path.join(__dirname, 'wallet-assets');

// A key or certificate can be given as PEM text, a file path, or base64 of the PEM.
function readPem(value) {
  if (!value) return null;
  const v = String(value).trim();
  if (v.startsWith('-----BEGIN')) return v;
  if (fs.existsSync(v)) return fs.readFileSync(v, 'utf8');
  const decoded = Buffer.from(v, 'base64').toString('utf8');
  return decoded.startsWith('-----BEGIN') ? decoded : null;
}
function readJson(value) {
  if (!value) return null;
  const v = String(value).trim();
  try {
    if (v.startsWith('{')) return JSON.parse(v);
    if (fs.existsSync(v)) return JSON.parse(fs.readFileSync(v, 'utf8'));
    return JSON.parse(Buffer.from(v, 'base64').toString('utf8'));
  } catch { return null; }
}

// Minimal ZIP writer (entries stored uncompressed), enough for a .pkpass.
function zip(files) {
  const local = []; const central = []; let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name); const crc = zlib.crc32(data) >>> 0;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8);
    h.writeUInt32LE(0, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(n.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const b64url = (b) => Buffer.from(b).toString('base64url');
function signJwtRS256(payload, privateKeyPem) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKeyPem);
  return `${head}.${body}.${b64url(sig)}`;
}

function createWallet({ db, env = process.env, publicUrl, describe, log = console }) {
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_registrations (
    device_id   TEXT NOT NULL,
    serial      TEXT NOT NULL,
    push_token  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (device_id, serial))`);

  db.exec('CREATE TABLE IF NOT EXISTS wallet_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const secret = (k) => db.prepare('SELECT value FROM wallet_secrets WHERE key = ?').get(k)?.value || null;
  const putSecret = (k, v) => db.prepare('INSERT OR REPLACE INTO wallet_secrets (key, value, updated_at) VALUES (?,?,?)').run(k, v, Date.now());

  // ---------- Apple ----------
  // Keys come from environment variables, or from the owner's setup in Admin → Wallet cards:
  // the server makes the private key and the request file (CSR), the owner uploads Apple's pass.cer back.
  const APPLE_VARS = { passTypeId: 'APPLE_PASS_TYPE_ID', teamId: 'APPLE_TEAM_ID', cert: 'APPLE_PASS_CERT', key: 'APPLE_PASS_KEY', wwdr: 'APPLE_WWDR_CERT' };
  const APPLE_NAMES = { passTypeId: 'Pass Type ID', teamId: 'Team ID', cert: 'pass certificate (pass.cer)', key: 'private key (download the request file again)', wwdr: 'Apple WWDR certificate' };
  const appleFromEnv = Object.values(APPLE_VARS).some((v) => env[v]);
  const apple = {}; let appleMissing = []; let appleEnabled = false;
  let appleKey = null; let appleCert = null; let wwdrCert = null;
  function loadApple() {
    Object.assign(apple, appleFromEnv ? {
      passTypeId: env.APPLE_PASS_TYPE_ID, teamId: env.APPLE_TEAM_ID,
      cert: readPem(env.APPLE_PASS_CERT), key: readPem(env.APPLE_PASS_KEY), keyPassword: env.APPLE_PASS_KEY_PASSWORD || '',
      wwdr: readPem(env.APPLE_WWDR_CERT),
    } : {
      passTypeId: secret('apple_pass_type_id'), teamId: secret('apple_team_id'),
      cert: secret('apple_cert'), key: secret('apple_key'), keyPassword: '', wwdr: secret('apple_wwdr'),
    });
    const names = appleFromEnv ? APPLE_VARS : APPLE_NAMES;
    appleMissing = Object.keys(APPLE_VARS).filter((k) => !apple[k]).map((k) => names[k]);
    appleKey = null; appleCert = null; wwdrCert = null;
    if (!appleMissing.length) {
      try {
        appleKey = apple.keyPassword ? forge.pki.decryptRsaPrivateKey(apple.key, apple.keyPassword) : forge.pki.privateKeyFromPem(apple.key);
        appleCert = forge.pki.certificateFromPem(apple.cert);
        wwdrCert = forge.pki.certificateFromPem(apple.wwdr);
        if (!appleKey) throw new Error('could not read the key (wrong APPLE_PASS_KEY_PASSWORD?)');
      } catch (e) {
        appleMissing.push('valid certificate/key: ' + e.message);
        log.error('Apple Wallet disabled: ' + e.message);
      }
    }
    appleEnabled = appleMissing.length === 0;
  }
  loadApple();
  const APPLE_WWDR_URL = 'https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer';
  // Accepts PEM text or the raw/base64 bytes of a .cer file.
  function parseCert(input) {
    const str = Buffer.isBuffer(input) ? null : String(input || '').trim();
    const raw = str === null ? input : Buffer.from(str, str.startsWith('-----BEGIN') ? 'utf8' : 'base64');
    if (!raw.length) throw new Error('Choose the certificate file.');
    const text = raw.toString('utf8');
    try {
      return text.includes('-----BEGIN CERTIFICATE') ? forge.pki.certificateFromPem(text) : forge.pki.certificateFromAsn1(forge.asn1.fromDer(raw.toString('binary')));
    } catch { throw new Error('That file is not a certificate. Upload the .cer file Apple gave you.'); }
  }
  const sameKey = (cert, keyPem) => {
    if (!keyPem) return false;
    try { const k = forge.pki.privateKeyFromPem(keyPem); return k.n.equals(cert.publicKey.n) && k.e.equals(cert.publicKey.e); } catch { return false; }
  };
  const issuedBy = (wwdrPem, cert) => { try { return forge.pki.certificateFromPem(wwdrPem).verify(cert); } catch { return false; } };
  async function fetchWwdr(cert) {
    try {
      const r = await fetch(APPLE_WWDR_URL, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return null;
      const pem = forge.pki.certificateToPem(parseCert(Buffer.from(await r.arrayBuffer())));
      return issuedBy(pem, cert) ? pem : null;
    } catch { return null; }
  }
  const appleWebService = publicUrl && publicUrl.startsWith('https://') ? publicUrl.replace(/\/$/, '') + '/wallet' : null;

  function signManifest(manifest) {
    const p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(manifest.toString('binary'));
    p7.addCertificate(appleCert);
    p7.addCertificate(wwdrCert);
    p7.addSigner({
      key: appleKey, certificate: appleCert, digestAlgorithm: forge.pki.oids.sha256,
      authenticatedAttributes: [
        { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
        { type: forge.pki.oids.messageDigest },
        { type: forge.pki.oids.signingTime, value: new Date() },
      ],
    });
    p7.sign({ detached: true });
    return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary');
  }

  // Car washes with GPS set: iPhone shows the card (and nearbyText) on the lock screen nearby. Apple allows 10.
  const nearby = (d) => d.locations.filter((l) => l.latitude != null && l.longitude != null).slice(0, 10)
    .map((l) => ({ latitude: l.latitude, longitude: l.longitude, relevantText: d.nearbyText }));
  function applePassJson(user) {
    const d = describe(user);
    const pass = {
      formatVersion: 1,
      passTypeIdentifier: apple.passTypeId,
      teamIdentifier: apple.teamId,
      serialNumber: user.member_number,
      organizationName: d.businessName,
      description: `${d.programName} punch card`,
      logoText: d.programName,
      foregroundColor: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(16, 40, 74)',
      labelColor: 'rgb(245, 196, 0)',
      sharingProhibited: true,
      ...(nearby(d).length ? { locations: nearby(d) } : {}),
      barcodes: [{ format: 'PKBarcodeFormatQR', message: d.walletCode, messageEncoding: 'iso-8859-1', altText: d.memberDisplay }],
      storeCard: {
        headerFields: [{ key: 'stamps', label: 'STAMPS', value: d.headerValue, changeMessage: 'Your punch card now has %@ stamps' }],
        primaryFields: [{ key: 'status', label: d.primaryLabel, value: d.primaryValue }],
        secondaryFields: [
          { key: 'name', label: 'MEMBER', value: d.name },
          { key: 'free', label: 'FREE WASHES READY', value: d.freeReady, changeMessage: 'Free wash ready! You have %@ free washes.' },
        ],
        auxiliaryFields: [{ key: 'member', label: 'MEMBER #', value: d.memberDisplay }],
        backFields: [
          { key: 'how', label: 'How it works', value: `1 stamp every visit, whatever wash you choose. After ${d.paidStamps} stamps, your next ${d.rewardShort} is free. ${d.expiryRule}` },
          { key: 'expiry', label: 'Next stamps to expire', value: d.nextExpiry },
          { key: 'redeem', label: 'Using a free wash', value: `Open your rewards page and tap Redeem: ${d.appUrl}`, attributedValue: `<a href="${d.appUrl}">Open your rewards page</a>` },
          ...d.locations.map((l, i) => ({ key: 'loc' + i, label: l.name, value: [l.address, l.phone].filter(Boolean).join('\n') })),
          { key: 'terms', label: 'Program terms', value: d.termsUrl },
        ],
      },
    };
    if (appleWebService) {
      pass.webServiceURL = appleWebService;
      pass.authenticationToken = d.walletAuth;
    }
    return pass;
  }

  function applePass(user) {
    if (!appleEnabled) throw new Error('Apple Wallet is not set up.');
    const files = { 'pass.json': Buffer.from(JSON.stringify(applePassJson(user))) };
    for (const f of fs.readdirSync(ASSETS)) files[f] = fs.readFileSync(path.join(ASSETS, f));
    const manifest = {};
    for (const [name, data] of Object.entries(files)) manifest[name] = crypto.createHash('sha1').update(data).digest('hex');
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
    files.signature = signManifest(files['manifest.json']);
    return zip(files);
  }

  // Ask Apple to tell every device holding this pass to fetch the new version.
  function pushApple(serial) {
    if (!appleEnabled) return;
    const regs = db.prepare('SELECT * FROM wallet_registrations WHERE serial = ?').all(serial);
    if (!regs.length) return;
    let client;
    try {
      client = http2.connect('https://api.push.apple.com', { cert: apple.cert, key: apple.key, passphrase: apple.keyPassword || undefined });
    } catch (e) { log.error('Apple push connect failed: ' + e.message); return; }
    client.on('error', (e) => log.error('Apple push error: ' + e.message));
    let pending = regs.length;
    for (const r of regs) {
      const req = client.request({ ':method': 'POST', ':path': `/3/device/${r.push_token}`, 'apns-topic': apple.passTypeId });
      req.on('response', (h) => {
        if (h[':status'] === 410) db.prepare('DELETE FROM wallet_registrations WHERE device_id = ? AND serial = ?').run(r.device_id, r.serial);
      });
      req.on('error', () => {});
      req.on('close', () => { if (--pending === 0) client.close(); });
      req.end('{}');
    }
  }

  // ---------- Google ----------
  // Keys come from environment variables, or from what the owner uploaded in Admin → Wallet cards
  // (stored in wallet_secrets, never sent back to the browser). Environment variables win.
  let gToken = null; // cached Google sign-in token
  const google = {}; let googleMissing = []; let googleEnabled = false; let googleSource = null;
  function loadGoogle() {
    const fromEnv = !!(env.GOOGLE_WALLET_ISSUER_ID || env.GOOGLE_WALLET_SERVICE_ACCOUNT);
    const sa = readJson(fromEnv ? env.GOOGLE_WALLET_SERVICE_ACCOUNT : secret('google_service_account'));
    google.issuerId = fromEnv ? env.GOOGLE_WALLET_ISSUER_ID : secret('google_issuer_id');
    google.email = sa?.client_email; google.key = sa?.private_key;
    googleSource = fromEnv ? 'environment' : (google.issuerId || google.email ? 'admin' : null);
    googleMissing = [];
    if (!google.issuerId) googleMissing.push('Issuer ID');
    if (!google.email || !google.key) googleMissing.push('service account key file');
    if (!publicUrl?.startsWith('https://')) googleMissing.push('PUBLIC_URL (the site\'s https address)');
    googleEnabled = googleMissing.length === 0;
    gToken = null;
  }
  loadGoogle();
  const classId = () => `${google.issuerId}.classic_rewards`;
  const objectId = (user) => `${google.issuerId}.member_${user.member_number}`;

  function googleClass(d) {
    return {
      id: classId(),
      issuerName: d.businessName,
      programName: d.programName,
      programLogo: { sourceUri: { uri: publicUrl.replace(/\/$/, '') + '/img/wallet-logo.png' }, contentDescription: { defaultValue: { language: 'en-US', value: d.businessName } } },
      hexBackgroundColor: '#10284a',
      countryCode: 'US',
      reviewStatus: 'UNDER_REVIEW',
      homepageUri: { uri: d.appUrl, description: 'Your rewards page' },
    };
  }
  function googleObject(user) {
    const d = describe(user);
    return {
      id: objectId(user),
      classId: classId(),
      state: user.active ? 'ACTIVE' : 'INACTIVE',
      accountId: user.member_number,
      accountName: d.name,
      loyaltyPoints: { label: 'Stamps', balance: { int: d.stamps } },
      secondaryLoyaltyPoints: { label: 'Free washes ready', balance: { int: d.freeReady } },
      barcode: { type: 'QR_CODE', value: d.walletCode, alternateText: d.memberDisplay },
      textModulesData: [
        { id: 'how', header: 'How it works', body: `1 stamp every visit. After ${d.paidStamps} stamps, your next ${d.rewardShort} is free. ${d.expiryRule}` },
        { id: 'expiry', header: 'Next stamps to expire', body: d.nextExpiry },
        { id: 'redeem', header: 'Using a free wash', body: 'Open your rewards page and tap Redeem.' },
      ],
      linksModuleData: { uris: [{ uri: d.appUrl, description: 'Open your rewards page', id: 'app' }] },
    };
  }
  function googleSaveUrl(user) {
    if (!googleEnabled) throw new Error('Google Wallet is not set up.');
    const d = describe(user);
    const jwt = signJwtRS256({
      iss: google.email, aud: 'google', typ: 'savetowallet', iat: Math.floor(Date.now() / 1000),
      origins: [new URL(publicUrl).origin],
      payload: { loyaltyClasses: [googleClass(d)], loyaltyObjects: [googleObject(user)] },
    }, google.key);
    return 'https://pay.google.com/gp/v/save/' + jwt;
  }

  async function googleAccessToken() {
    if (gToken && gToken.exp > Date.now() + 60_000) return gToken.value;
    const now = Math.floor(Date.now() / 1000);
    const assertion = signJwtRS256({ iss: google.email, scope: 'https://www.googleapis.com/auth/wallet_object.issuer',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }, google.key);
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!r.ok) throw new Error('Google token request failed: ' + r.status);
    const j = await r.json();
    gToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return gToken.value;
  }
  async function pushGoogle(user) {
    if (!googleEnabled) return;
    const obj = googleObject(user);
    const r = await fetch(`https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject/${encodeURIComponent(obj.id)}`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + await googleAccessToken(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: obj.state, loyaltyPoints: obj.loyaltyPoints, secondaryLoyaltyPoints: obj.secondaryLoyaltyPoints, barcode: obj.barcode, accountName: obj.accountName, textModulesData: obj.textModulesData }),
    });
    if (!r.ok && r.status !== 404) throw new Error('Google Wallet update failed: ' + r.status); // 404 = card never saved
  }

  // Call after anything that changes what the card shows. Never blocks or fails the request.
  function sync(userId) {
    setImmediate(async () => {
      try {
        const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'customer'").get(userId);
        if (!user) return;
        pushApple(user.member_number);
        await pushGoogle(user);
      } catch (e) { log.error('Wallet update: ' + e.message); }
    });
  }

  // ---------- Apple Wallet web service (devices call these to stay up to date) ----------
  const express = require('express');
  const router = express.Router();
  const secs = (ms) => Math.floor(ms / 1000);
  function passOwner(req, res) {
    if (!appleEnabled || req.params.passTypeId !== apple.passTypeId) { res.sendStatus(404); return null; }
    const user = db.prepare("SELECT * FROM users WHERE member_number = ? AND role = 'customer'").get(req.params.serial);
    if (!user) { res.sendStatus(404); return null; }
    const given = String(req.get('Authorization') || '').replace(/^ApplePass /, '');
    const want = describe(user).walletAuth;
    if (given.length !== want.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want))) { res.sendStatus(401); return null; }
    return user;
  }
  router.post('/v1/devices/:deviceId/registrations/:passTypeId/:serial', express.json({ limit: '4kb' }), (req, res) => {
    if (!passOwner(req, res)) return;
    const token = String(req.body?.pushToken || '');
    if (!/^[0-9a-fA-F]{16,200}$/.test(token) || !/^[\w-]{1,128}$/.test(req.params.deviceId)) return res.sendStatus(400);
    const existed = db.prepare('SELECT 1 FROM wallet_registrations WHERE device_id = ? AND serial = ?').get(req.params.deviceId, req.params.serial);
    db.prepare('INSERT OR REPLACE INTO wallet_registrations (device_id, serial, push_token, created_at) VALUES (?,?,?,?)')
      .run(req.params.deviceId, req.params.serial, token, Date.now());
    res.sendStatus(existed ? 200 : 201);
  });
  router.delete('/v1/devices/:deviceId/registrations/:passTypeId/:serial', (req, res) => {
    if (!passOwner(req, res)) return;
    db.prepare('DELETE FROM wallet_registrations WHERE device_id = ? AND serial = ?').run(req.params.deviceId, req.params.serial);
    res.sendStatus(200);
  });
  router.get('/v1/devices/:deviceId/registrations/:passTypeId', (req, res) => {
    if (!appleEnabled || req.params.passTypeId !== apple.passTypeId) return res.sendStatus(404);
    const since = Number(req.query.passesUpdatedSince) || 0;
    const rows = db.prepare(`SELECT u.member_number, u.updated_at FROM wallet_registrations w JOIN users u ON u.member_number = w.serial
      WHERE w.device_id = ? AND u.updated_at > ?`).all(req.params.deviceId, since * 1000);
    if (!rows.length) return res.sendStatus(204);
    res.json({ serialNumbers: rows.map((r) => r.member_number), lastUpdated: String(Math.max(...rows.map((r) => secs(r.updated_at)))) });
  });
  router.get('/v1/passes/:passTypeId/:serial', (req, res) => {
    const user = passOwner(req, res);
    if (!user) return;
    const since = Date.parse(req.get('If-Modified-Since') || '');
    if (since && secs(user.updated_at) <= secs(since)) return res.sendStatus(304);
    res.set('Content-Type', 'application/vnd.apple.pkpass');
    res.set('Last-Modified', new Date(secs(user.updated_at) * 1000).toUTCString());
    res.send(applePass(user));
  });
  router.post('/v1/log', express.json({ limit: '16kb' }), (req, res) => {
    for (const line of (req.body?.logs || []).slice(0, 20)) log.warn('Apple Wallet: ' + String(line).slice(0, 300));
    res.sendStatus(200);
  });

  return {
    get apple() {
      return { enabled: appleEnabled, missing: appleMissing, autoUpdate: !!appleWebService, source: appleFromEnv ? 'environment' : (apple.cert || secret('apple_pending_key') ? 'admin' : null),
        passTypeId: apple.passTypeId || null, teamId: apple.teamId || null, certExpires: appleCert ? appleCert.validity.notAfter.getTime() : null,
        requestMade: !!secret('apple_pending_key'), needsWwdr: !appleFromEnv && !!apple.cert && !apple.wwdr };
    },
    // Step 1 of the owner's setup: a private key that stays on the server, and the request file for Apple.
    appleRequest() {
      if (appleFromEnv) throw new Error('Apple Wallet is set in the server settings (environment). Change it there.');
      let keyPem = secret('apple_pending_key');
      if (!keyPem) {
        keyPem = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
        putSecret('apple_pending_key', keyPem);
      }
      const key = forge.pki.privateKeyFromPem(keyPem);
      const csr = forge.pki.createCertificationRequest();
      csr.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
      csr.setSubject([{ name: 'commonName', value: 'Classic Rewards' }]);
      csr.sign(key, forge.md.sha256.create());
      return forge.pki.certificationRequestToPem(csr);
    },
    // Step 2: the pass.cer Apple made from that request. Pass Type ID and Team ID are read from it.
    async setAppleCertificate(input) {
      if (appleFromEnv) throw new Error('Apple Wallet is set in the server settings (environment). Change it there.');
      const cert = parseCert(input);
      const pending = secret('apple_pending_key'); const current = secret('apple_key');
      const keyPem = sameKey(cert, pending) ? pending : sameKey(cert, current) ? current : null;
      if (!keyPem) throw new Error('This certificate was made from a different request file. Click "Download request file" here, upload that file to Apple, and use the certificate Apple gives you for it.');
      const passTypeId = cert.subject.getField({ type: '0.9.2342.19200300.100.1.1' })?.value;
      const teamId = cert.subject.getField('OU')?.value;
      if (!passTypeId || !passTypeId.startsWith('pass.')) throw new Error('This is not a Pass Type ID certificate. Make it from Identifiers → Pass Type IDs on the Apple Developer site.');
      if (!teamId) throw new Error('The certificate has no Team ID in it.');
      if (cert.validity.notAfter.getTime() < Date.now()) throw new Error('This certificate has expired. Make a new one at Apple.');
      let wwdr = apple.wwdr && !appleFromEnv && issuedBy(apple.wwdr, cert) ? apple.wwdr : null;
      if (!wwdr) wwdr = await fetchWwdr(cert);
      putSecret('apple_key', keyPem); putSecret('apple_cert', forge.pki.certificateToPem(cert));
      putSecret('apple_pass_type_id', passTypeId); putSecret('apple_team_id', teamId);
      if (wwdr) putSecret('apple_wwdr', wwdr); else db.prepare("DELETE FROM wallet_secrets WHERE key = 'apple_wwdr'").run();
      db.prepare("DELETE FROM wallet_secrets WHERE key = 'apple_pending_key'").run();
      loadApple();
    },
    // Only if the server couldn't download Apple's WWDR certificate itself.
    setAppleWwdr(input) {
      if (appleFromEnv) throw new Error('Apple Wallet is set in the server settings (environment). Change it there.');
      if (!apple.cert) throw new Error('Upload your pass certificate first.');
      const pem = forge.pki.certificateToPem(parseCert(input));
      if (!issuedBy(pem, forge.pki.certificateFromPem(apple.cert))) throw new Error('That is not the Apple certificate that signed your pass certificate. Download "Worldwide Developer Relations - G4" from Apple.');
      putSecret('apple_wwdr', pem);
      loadApple();
    },
    clearApple() {
      db.prepare("DELETE FROM wallet_secrets WHERE key LIKE 'apple_%'").run();
      loadApple();
    },
    // Signs a sample card and checks the certificate chain and dates.
    testApple() {
      if (!appleEnabled) throw new Error('Apple Wallet is not connected yet. Missing: ' + appleMissing.join(', ') + '.');
      const now = Date.now();
      if (appleCert.validity.notAfter.getTime() < now) throw new Error('The pass certificate expired. Make a new one (steps 3–5).');
      if (!wwdrCert.verify(appleCert)) throw new Error('The Apple WWDR certificate does not match the pass certificate.');
      if (!sameKey(appleCert, forge.pki.privateKeyToPem(appleKey))) throw new Error('The private key does not match the certificate.');
      signManifest(Buffer.from('{}'));
      return { certExpires: appleCert.validity.notAfter.getTime() };
    },
    get google() {
      return { enabled: googleEnabled, missing: googleMissing, source: googleSource, issuerId: google.issuerId || null, serviceAccountEmail: google.email || null };
    },
    // Owner's upload from Admin. Checks the key is a real Google service account key first.
    setGoogle({ issuerId, serviceAccountJson }) {
      if (env.GOOGLE_WALLET_ISSUER_ID || env.GOOGLE_WALLET_SERVICE_ACCOUNT) throw new Error('Google Wallet is set in the server settings (environment). Change it there.');
      const t = Date.now(); const put = db.prepare('INSERT OR REPLACE INTO wallet_secrets (key, value, updated_at) VALUES (?,?,?)');
      if (issuerId != null) put.run('google_issuer_id', issuerId, t);
      if (serviceAccountJson != null) put.run('google_service_account', serviceAccountJson, t);
      loadGoogle();
    },
    clearGoogle() {
      db.prepare("DELETE FROM wallet_secrets WHERE key LIKE 'google_%'").run();
      loadGoogle();
    },
    // Ask Google for a sign-in token with the key: proves the key file works.
    async testGoogle() {
      if (!google.email || !google.key) throw new Error('Upload the service account key file first.');
      gToken = null;
      await googleAccessToken();
      return true;
    },
    applePass, applePassJson, googleSaveUrl, googleObject, sync, router,
  };
}

module.exports = { createWallet, zip, signJwtRS256 };
