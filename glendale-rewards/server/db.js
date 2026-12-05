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

CREATE TABLE IF NOT EXISTS transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id  INTEGER NOT NULL REFERENCES users(id),
  employee_id  INTEGER REFERENCES users(id),
  type         TEXT    NOT NULL CHECK (type IN ('earn','redeem','adjust','bonus','legacy')),
  points       INTEGER NOT NULL,
  service_id   INTEGER REFERENCES services(id),
  reward_id    INTEGER REFERENCES rewards(id),
  description  TEXT    NOT NULL DEFAULT '',
  amount_cents INTEGER,
  method       TEXT    NOT NULL DEFAULT 'system' CHECK (method IN ('qr','manual','system')),
  note         TEXT    NOT NULL DEFAULT '',
  voided_at    INTEGER,
  voided_by    INTEGER REFERENCES users(id),
  void_reason  TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tx_created  ON transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_tx_employee ON transactions(employee_id);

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
  business_name: 'Glendale Car Wash',
  business_phone: '',
  business_address: 'Glendale, CA',
  business_website: 'https://www.glendalecarwash.com',
  program_name: 'Glendale Clean Rewards',
  signup_bonus: '25',
  // Fraud controls
  earn_cooldown_minutes: '30',
  max_earns_per_day: '2',
  qr_ttl_seconds: '300',
  cashier_manual_entry: '0',   // 0 = cashiers must scan a live QR; managers can always look up manually
  max_manual_adjust: '500',    // largest single adjustment a manager may make (owners unlimited)
  // Points never expire. Stored for display/clarity; there is no expiry job.
  points_expire: 'never',
};

const DEFAULT_SERVICES = [
  ['Express Wash', 'Exterior wash and spot-free rinse', 1200, 10, 1],
  ['Deluxe Wash', 'Express plus undercarriage, triple foam and tire shine', 1800, 15, 2],
  ['Ultimate Wash', 'Deluxe plus hot wax, wheel cleaner and Rain-X', 2400, 20, 3],
  ['Full Service Wash', 'Ultimate exterior plus interior vacuum and windows', 3500, 30, 4],
  ['Interior Detail', 'Deep interior clean and shampoo', 9900, 60, 5],
];

const DEFAULT_REWARDS = [
  ['$5 Off Any Wash', 'Five dollars off any wash package', 'discount', 50, 1],
  ['Free Tire Shine Upgrade', 'Add tire shine to any wash', 'service', 40, 2],
  ['Free Express Wash', 'One Express Wash on us', 'free_wash', 100, 3],
  ['Free Deluxe Wash', 'One Deluxe Wash on us', 'free_wash', 150, 4],
  ['Free Ultimate Wash', 'One Ultimate Wash on us', 'free_wash', 200, 5],
  ['20% Off Interior Detail', 'Twenty percent off a full interior detail', 'discount', 250, 6],
];

function now() { return Date.now(); }

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

  if (db.prepare('SELECT COUNT(*) n FROM services').get().n === 0) {
    const s = db.prepare('INSERT INTO services (name, description, price_cents, points, sort_order) VALUES (?,?,?,?,?)');
    for (const row of DEFAULT_SERVICES) s.run(...row);
  }
  if (db.prepare('SELECT COUNT(*) n FROM rewards').get().n === 0) {
    const r = db.prepare('INSERT INTO rewards (name, description, kind, points_cost, sort_order) VALUES (?,?,?,?,?)');
    for (const row of DEFAULT_REWARDS) r.run(...row);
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

  db.audit = (actorId, action, targetId, details, ip) => {
    db.prepare('INSERT INTO audit_log (actor_id, action, target_id, details, ip, created_at) VALUES (?,?,?,?,?,?)')
      .run(actorId ?? null, action, targetId ?? null, JSON.stringify(details || {}), ip || null, now());
  };

  return db;
}

module.exports = { open, now, DEFAULT_SETTINGS };
