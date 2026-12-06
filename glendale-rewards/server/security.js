'use strict';
const crypto = require('node:crypto');

// ---------- Passwords (scrypt, per-user salt) ----------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, n, saltB64, hashB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: SCRYPT.r, p: SCRYPT.p });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// A real hash to compare against when the email is unknown, so response timing
// does not reveal which emails have accounts.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must include at least one letter and one number.';
  return null;
}

// ---------- Session tokens ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

// ---------- Member numbers ----------
function newMemberNumber() {
  // 10 digits, grouped for readability on the card: 1234 5678 90
  let digits = '';
  while (digits.length < 10) digits += crypto.randomInt(0, 10);
  if (digits[0] === '0') digits = '1' + digits.slice(1);
  return digits;
}

// ---------- QR tokens ----------
// Payload: GCW1.<base64url(json)>.<base64url(hmac)>
// json = { m: member_number, v: qr_version, i: issued_ms, n: nonce, r?: reward_id }
// The HMAC key is server-side only, so a QR code cannot be forged or edited.
// Codes expire after qr_ttl_seconds, and each nonce is burned on use (no replay,
// no screenshot sharing). Bumping qr_version revokes every outstanding code.
function createQrToken(secret, { memberNumber, qrVersion, rewardId }) {
  const body = { m: memberNumber, v: qrVersion, i: Date.now(), n: crypto.randomBytes(9).toString('base64url') };
  if (rewardId) body.r = rewardId;
  const data = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update('GCW1.' + data).digest('base64url');
  return { token: `GCW1.${data}.${sig}`, issuedAt: body.i, nonce: body.n };
}

function parseQrToken(secret, token, ttlSeconds) {
  if (typeof token !== 'string') return { error: 'Invalid code.' };
  token = token.trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'GCW1') return { error: 'This is not a Glendale Car Wash rewards code.' };
  const expected = crypto.createHmac('sha256', secret).update('GCW1.' + parts[1]).digest();
  let given;
  try { given = Buffer.from(parts[2], 'base64url'); } catch { return { error: 'Invalid code.' }; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { error: 'This code is not valid. Ask the customer to refresh their QR code.' };
  }
  let body;
  try { body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return { error: 'Invalid code.' }; }
  const age = Date.now() - Number(body.i);
  if (!(age >= -60_000 && age <= ttlSeconds * 1000)) {
    return { error: 'This QR code has expired. Ask the customer to refresh it in their app.' };
  }
  return { memberNumber: String(body.m), qrVersion: Number(body.v), nonce: String(body.n), rewardId: body.r ? Number(body.r) : null };
}

// ---------- Wallet card codes ----------
// Wallet passes show a fixed code: GCW2.<member>.<qr_version>.<hmac>. It doesn't expire,
// so it may add stamps (cooldown and daily limits still apply) but cashiers cannot
// redeem a free wash with it. Bumping qr_version revokes it, and the pass updates itself.
function walletSig(secret, memberNumber, qrVersion) {
  return crypto.createHmac('sha256', secret).update(`GCW2.${memberNumber}.${qrVersion}`).digest('base64url').slice(0, 22);
}
function createWalletToken(secret, { memberNumber, qrVersion }) {
  return `GCW2.${memberNumber}.${qrVersion}.${walletSig(secret, memberNumber, qrVersion)}`;
}
function parseWalletToken(secret, token) {
  const parts = String(token).trim().split('.');
  if (parts.length !== 4 || parts[0] !== 'GCW2' || !/^\d{10}$/.test(parts[1]) || !/^\d+$/.test(parts[2])) return { error: 'Invalid code.' };
  const expected = Buffer.from(walletSig(secret, parts[1], parts[2]));
  const given = Buffer.from(parts[3]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { error: 'This wallet card is not valid.' };
  return { memberNumber: parts[1], qrVersion: Number(parts[2]) };
}
// ---------- Register location codes ----------
// A printed sticker at each register: GCWLOC.<location id>.<hmac>. Scanning it sets that
// device's location. Signed so a made-up code can't point a register at the wrong place.
const locationSig = (secret, id) => crypto.createHmac('sha256', secret).update('GCWLOC.' + id).digest('base64url').slice(0, 16);
const createLocationToken = (secret, id) => `GCWLOC.${id}.${locationSig(secret, id)}`;
function parseLocationToken(secret, token) {
  const parts = String(token).trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'GCWLOC' || !/^\d{1,9}$/.test(parts[1])) return null;
  const want = Buffer.from(locationSig(secret, parts[1])); const got = Buffer.from(parts[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? Number(parts[1]) : null;
}

// Secret for Apple Wallet's update service: derived per pass, nothing stored.
const walletAuthToken = (secret, memberNumber) =>
  crypto.createHmac('sha256', secret).update('apple-auth:' + memberNumber).digest('base64url');

// ---------- Rate limiting (in-memory, per key) ----------
function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length) hits.set(k, kept); else hits.delete(k);
    }
  }, windowMs).unref();
  return (key) => {
    const t = Date.now();
    const arr = (hits.get(key) || []).filter((x) => x > t - windowMs);
    arr.push(t);
    hits.set(key, arr);
    return arr.length <= max;
  };
}

// ---------- HTTP hardening ----------
function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "img-src 'self' data:",
    "style-src 'self'",
    "script-src 'self'",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// CSRF: state-changing API calls must be JSON sent by our own scripts (custom header,
// which browsers will not attach cross-site without a CORS preflight we never allow),
// and, when the browser sends an Origin, it must be ours.
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'GCWRewards') {
    return res.status(403).json({ error: 'Request blocked.' });
  }
  const origin = req.get('Origin');
  if (origin) {
    const host = req.get('Host');
    let ok = false;
    try { ok = new URL(origin).host === host; } catch { ok = false; }
    if (!ok) return res.status(403).json({ error: 'Request blocked.' });
  }
  next();
}

module.exports = {
  hashPassword, verifyPassword, DUMMY_HASH, passwordProblem,
  sha256, newToken, newMemberNumber,
  createQrToken, parseQrToken, createWalletToken, parseWalletToken, walletAuthToken,
  createLocationToken, parseLocationToken,
  rateLimiter, securityHeaders, csrfGuard,
};
