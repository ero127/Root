'use strict';
// SQLite storage using Node's built-in driver (no native build step needed).
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  role            TEXT    NOT NULL CHECK (role IN ('customer','cashier','manager','owner')),
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  phone           TEXT,
  first_name      TEXT    NOT NULL,
  last_name       TEXT    NOT NULL DEFAULT '',
  password_hash   TEXT    NOT NULL,
  member_number   TEXT    UNIQUE,
  points_balance  INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  lifetime_points INTEGER NOT NULL DEFAULT 0,
  qr_version      INTEGER NOT NULL DEFAULT 1,
  active          INTEGER NOT NULL DEFAULT 1,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    INTEGER,
  last_login_at   INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_role  ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  user_agent  TEXT,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS services (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  points      INTEGER NOT NULL CHECK (points >= 0),
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rewards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  kind        TEXT    NOT NULL CHECK (kind IN ('free_wash','discount','service','other')),
  points_cost INTEGER NOT NULL CHECK (points_cost > 0),
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS locations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  address     TEXT    NOT NULL DEFAULT '',
  phone       TEXT    NOT NULL DEFAULT '',
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id  INTEGER NOT NULL REFERENCES users(id),
  employee_id  INTEGER REFERENCES users(id),
  type         TEXT    NOT NULL CHECK (type IN ('earn','redeem','adjust','bonus','legacy','expire')),
  points       INTEGER NOT NULL,
  service_id   INTEGER REFERENCES services(id),
  reward_id    INTEGER REFERENCES rewards(id),
  location_id  INTEGER REFERENCES locations(id),
  description  TEXT    NOT NULL DEFAULT '',
  amount_cents INTEGER,
  method       TEXT    NOT NULL DEFAULT 'system' CHECK (method IN ('qr','wallet','manual','system')),
  note         TEXT    NOT NULL DEFAULT '',
  voided_at    INTEGER,
  voided_by    INTEGER REFERENCES users(id),
  void_reason  TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tx_created  ON transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_tx_employee ON transactions(employee_id);

-- One row per stamp, like a dated box on the paper card. A stamp expires
-- stamp_expiry_months after it was earned unless it is used first (oldest first).
CREATE TABLE IF NOT EXISTS stamps (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id   INTEGER NOT NULL REFERENCES users(id),
  source_tx_id  INTEGER REFERENCES transactions(id),
  earned_at     INTEGER NOT NULL,
  expires_at    INTEGER,
  used_at       INTEGER,
  used_tx_id    INTEGER REFERENCES transactions(id),
  expired_at    INTEGER,
  expire_tx_id  INTEGER REFERENCES transactions(id)
);
CREATE INDEX IF NOT EXISTS idx_stamps_live ON stamps(customer_id, used_at, expired_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_stamps_source ON stamps(source_tx_id);
CREATE INDEX IF NOT EXISTS idx_stamps_expiry ON stamps(expires_at) WHERE used_at IS NULL AND expired_at IS NULL;

-- Every QR code is single-use: once a scan earns or redeems, its nonce is burned.
CREATE TABLE IF NOT EXISTS used_qr_nonces (
  nonce    TEXT    PRIMARY KEY,
  used_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   INTEGER REFERENCES users(id),
  action     TEXT    NOT NULL,
  target_id  INTEGER,
  details    TEXT    NOT NULL DEFAULT '{}',
  ip         TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
`;

const DEFAULT_SETTINGS = {
  business_name: 'Glendale Classic Car Wash',
  business_website: 'https://www.glendalecarwash.com',
  program_name: 'Classic Rewards',
  // Balances are counted in stamps: every visit earns exactly 1 stamp, whatever the wash.
  // (Database columns are still called "points"; 1 point = 1 stamp.)
  signup_bonus: '0',
  // Fraud controls
  earn_cooldown_minutes: '30',
  max_earns_per_day: '2',
  qr_ttl_seconds: '300',
  cashier_manual_entry: '0',   // 0 = cashiers must scan a live QR; managers can always look up manually
  max_manual_adjust: '20',     // largest single adjustment (in stamps) a manager may make (owners unlimited)
  // Each stamp expires this many months after it was earned, if unused. 0 = never.
  stamp_expiry_months: '12',
};

const DEFAULT_LOCATIONS = [
  ['Colorado St', '725 E. Colorado St., Glendale, CA 91205', '818-334-3400', 1],
  ['San Fernando Rd', '5720 San Fernando Rd., Glendale, CA 91202', '818-247-3537', 2],
];

// Mirrors the paper card: 1 stamp per visit, whatever the wash; 9 stamps earn the
// 10th regular wash free. Wash packages are recorded for reporting only (they all earn 1 stamp).
// Prices are left at 0 (hidden) until the owner enters them in Admin.
const DEFAULT_SERVICES = [
  ['Regular Wash', 'Our basic exterior car wash', 0, 1, 1],
  ['Deluxe Wash', 'Regular wash plus extras', 0, 1, 2],
  ['Premium Wash', 'Our top exterior package', 0, 1, 3],
  ['Full Service Wash', 'Exterior wash plus interior clean', 0, 1, 4],
];

const DEFAULT_REWARDS = [
  ['Free Regular Wash', 'Your 10th regular wash is on us', 'free_wash', 9, 1],
];

function now() { return Date.now(); }
// Same day of the month, N months later (Mar 31 + 1 month = Apr 30).
function addMonths(ms, months) {
  const d = new Date(ms);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d.getTime();
}

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  // Upgrade: older databases have transactions CHECKs without 'expire'/'wallet'. Rebuild the table.
  const txSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='transactions'").get()?.sql || '';
  if (txSql && !txSql.includes("'expire'")) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
    db.exec("ALTER TABLE transactions RENAME TO transactions_old");
    db.exec(SCHEMA.slice(SCHEMA.indexOf('CREATE TABLE IF NOT EXISTS transactions'), SCHEMA.indexOf('CREATE INDEX IF NOT EXISTS idx_tx_customer')));
    const cols = db.prepare('PRAGMA table_info(transactions_old)').all().map((c) => c.name).join(', ');
    db.exec(`INSERT INTO transactions (${cols}) SELECT ${cols} FROM transactions_old; DROP TABLE transactions_old;`);
    db.exec('COMMIT; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA); // recreate indexes
  }

  // Upgrades for databases created before locations existed.
  const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
  if (!txCols.includes('location_id')) db.exec('ALTER TABLE transactions ADD COLUMN location_id INTEGER REFERENCES locations(id)');
  // Where an employee normally works: their register picks this location automatically.
  // GPS position of each car wash: lets iPhones show the wallet card when a customer is nearby.
  const locCols = db.prepare('PRAGMA table_info(locations)').all().map((c) => c.name);
  if (!locCols.includes('latitude')) db.exec('ALTER TABLE locations ADD COLUMN latitude REAL; ALTER TABLE locations ADD COLUMN longitude REAL;');
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('home_location_id')) db.exec('ALTER TABLE users ADD COLUMN home_location_id INTEGER REFERENCES locations(id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_location ON transactions(location_id)');

  // Upgrade from the earlier version that counted 10 points per stamp: convert to stamps.
  const oldScale = db.prepare("SELECT value FROM settings WHERE key = 'stamp_points'").get();
  if (oldScale) {
    const per = Math.max(1, parseInt(oldScale.value, 10) || 10);
    db.exec('BEGIN');
    // Whole stamps only (round down); reward costs round up so nothing gets cheaper.
    db.prepare('UPDATE users SET points_balance = CAST(points_balance / ? AS INTEGER), lifetime_points = CAST(lifetime_points / ? AS INTEGER)').run(per, per);
    db.prepare("UPDATE transactions SET points = CASE WHEN type = 'earn' THEN 1 ELSE CAST(points / ? AS INTEGER) END").run(per);
    db.prepare('UPDATE rewards SET points_cost = MAX(1, CAST((points_cost + ? - 1) / ? AS INTEGER))').run(per, per);
    db.exec("UPDATE services SET points = 1; DELETE FROM settings WHERE key = 'stamp_points'");
    db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) / ? AS INTEGER) WHERE key IN ('signup_bonus','max_manual_adjust')").run(per);
    db.exec('COMMIT');
  }

  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

  if (db.prepare('SELECT COUNT(*) n FROM locations').get().n === 0) {
    const l = db.prepare('INSERT INTO locations (name, address, phone, sort_order) VALUES (?,?,?,?)');
    for (const row of DEFAULT_LOCATIONS) l.run(...row);
  }
  if (db.prepare('SELECT COUNT(*) n FROM services').get().n === 0) {
    const s = db.prepare('INSERT INTO services (name, description, price_cents, points, sort_order) VALUES (?,?,?,?,?)');
    for (const row of DEFAULT_SERVICES) s.run(...row);
  }
  if (db.prepare('SELECT COUNT(*) n FROM rewards').get().n === 0) {
    const r = db.prepare('INSERT INTO rewards (name, description, kind, points_cost, sort_order) VALUES (?,?,?,?,?)');
    for (const row of DEFAULT_REWARDS) r.run(...row);
  }

  // Privacy: remove customer IP addresses and device details stored by older versions.
  db.exec(`UPDATE audit_log SET ip = NULL WHERE ip IS NOT NULL AND actor_id IN (SELECT id FROM users WHERE role = 'customer');
    UPDATE sessions SET ip = NULL, user_agent = NULL WHERE (ip IS NOT NULL OR user_agent IS NOT NULL) AND user_id IN (SELECT id FROM users WHERE role = 'customer');`);

  // Upgrade: give existing balances dated stamp rows (newest positive transactions first).
  const needStamps = db.prepare(`SELECT u.id, u.points_balance FROM users u WHERE u.role = 'customer' AND u.points_balance > 0
    AND NOT EXISTS (SELECT 1 FROM stamps s WHERE s.customer_id = u.id)`).all();
  if (needStamps.length) {
    const months = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'stamp_expiry_months'").get()?.value, 10) || 0;
    const ins = db.prepare('INSERT INTO stamps (customer_id, source_tx_id, earned_at, expires_at) VALUES (?,?,?,?)');
    db.exec('BEGIN');
    for (const u of needStamps) {
      let left = u.points_balance;
      for (const t of db.prepare("SELECT id, points, created_at FROM transactions WHERE customer_id = ? AND points > 0 AND voided_at IS NULL ORDER BY created_at DESC").all(u.id)) {
        for (let i = 0; i < t.points && left > 0; i++, left--) ins.run(u.id, t.id, t.created_at, months ? addMonths(t.created_at, months) : null);
        if (!left) break;
      }
      for (; left > 0; left--) ins.run(u.id, null, Date.now(), months ? addMonths(Date.now(), months) : null);
    }
    db.exec('COMMIT');
  }

  // Run fn inside a write transaction; roll back on any throw.
  db.tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  db.getSettings = () => {
    const out = {};
    for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) out[key] = value;
    return out;
  };
  db.setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  db.settingInt = (key) => parseInt(db.setting(key), 10) || 0;

  // Customers' IP addresses are never stored: only employees' (for fraud checks).
  const isCustomer = (id) => id != null && db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'customer'").get(id);
  db.audit = (actorId, action, targetId, details, ip) => {
    if (isCustomer(actorId)) ip = null;
    db.prepare('INSERT INTO audit_log (actor_id, action, target_id, details, ip, created_at) VALUES (?,?,?,?,?,?)')
      .run(actorId ?? null, action, targetId ?? null, JSON.stringify(details || {}), ip || null, now());
  };

  return db;
}

module.exports = { open, now, addMonths, DEFAULT_SETTINGS };
