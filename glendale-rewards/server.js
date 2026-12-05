'use strict';
// Glendale Car Wash Rewards: server entry point.
process.env.TZ = process.env.TZ || 'America/Los_Angeles';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open, now } = require('./server/db');
const { createApp } = require('./server/app');
const sec = require('./server/security');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PORT = Number(process.env.PORT || 3000);
fs.mkdirSync(DATA_DIR, { recursive: true });

// QR signing key: from env, or generated once and kept in the data folder.
function loadSecret() {
  if (process.env.QR_SECRET && process.env.QR_SECRET.length >= 32) return process.env.QR_SECRET;
  const file = path.join(DATA_DIR, 'qr-secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('base64'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

const db = open(process.env.DB_FILE || path.join(DATA_DIR, 'rewards.db'));

// First run: create the owner account.
if (!db.prepare("SELECT 1 FROM users WHERE role = 'owner'").get()) {
  const email = (process.env.OWNER_EMAIL || 'owner@glendalecarwash.com').toLowerCase();
  const password = process.env.OWNER_PASSWORD || 'Owner-' + crypto.randomBytes(6).toString('base64url') + '7';
  const problem = sec.passwordProblem(password);
  if (problem) { console.error('OWNER_PASSWORD: ' + problem); process.exit(1); }
  const t = now();
  db.prepare(`INSERT INTO users (role, email, first_name, last_name, password_hash, created_at, updated_at)
    VALUES ('owner', ?, 'Owner', '', ?, ?, ?)`).run(email, sec.hashPassword(password), t, t);
  console.log('\n  Owner account created');
  console.log('  Email:    ' + email);
  if (!process.env.OWNER_PASSWORD) console.log('  Password: ' + password + '   (shown once; change it after signing in)');
  console.log('');
}

const app = createApp({
  db,
  qrSecret: loadSecret(),
  secureCookies: process.env.NODE_ENV === 'production',
  trustProxy: process.env.TRUST_PROXY === '1',
  // The site's public https address (needed for wallet cards that update themselves).
  publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || null,
});
const w = app.locals.wallet;
console.log(`Apple Wallet: ${w.apple.enabled ? 'on' + (w.apple.autoUpdate ? ' (auto-update)' : '') : 'off (missing ' + w.apple.missing.join(', ') + ')'}`);
console.log(`Google Wallet: ${w.google.enabled ? 'on' : 'off (missing ' + w.google.missing.join(', ') + ')'}`);

app.listen(PORT, () => {
  console.log(`Glendale Car Wash Rewards running at http://localhost:${PORT}`);
});
