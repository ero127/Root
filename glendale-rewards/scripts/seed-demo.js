'use strict';
// Fills the database with demo employees, customers and 60 days of visits.
// For trying the system out only. Do not run against the live database.
process.env.TZ = process.env.TZ || 'America/Los_Angeles';
const path = require('node:path');
const { open, now } = require('../server/db');
const sec = require('../server/security');
const { createLedger } = require('../server/stamps');

const db = open(process.env.DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'rewards.db'));
const PASSWORD = 'Demo1234';
const hash = sec.hashPassword(PASSWORD);
const t0 = now();

function user(role, email, first, last, phone) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return existing.id;
  const member = role === 'customer' ? sec.newMemberNumber() : null;
  return Number(db.prepare(`INSERT INTO users (role, email, phone, first_name, last_name, password_hash, member_number, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(role, email, phone, first, last, hash, member, t0 - 75 * 864e5, t0).lastInsertRowid);
}

if (!db.prepare("SELECT 1 FROM users WHERE role='owner'").get()) user('owner', 'owner@demo.test', 'Olivia', 'Owner', null);
const cashier = user('cashier', 'cashier@demo.test', 'Carlos', 'Cashier', '8185550101');
const manager = user('manager', 'manager@demo.test', 'Maya', 'Manager', '8185550102');
const names = [['Ana', 'Hakobyan'], ['Ben', 'Lopez'], ['Chloe', 'Kim'], ['David', 'Petrosyan'], ['Elena', 'Garcia'], ['Frank', 'Nguyen'],
  ['Grace', 'Sarkisian'], ['Hector', 'Ramirez'], ['Isabel', 'Chen'], ['Jack', 'Martin'], ['Karen', 'Avetisyan'], ['Leo', 'Brown']];
const services = db.prepare('SELECT * FROM services WHERE active = 1').all();
const rewards = db.prepare('SELECT * FROM rewards WHERE active = 1 ORDER BY points_cost').all();
const locations = db.prepare('SELECT id FROM locations WHERE active = 1').all().map((l) => l.id);

const ledger = createLedger(db);
db.tx(() => {
  names.forEach(([f, l], i) => {
    const email = `${f.toLowerCase()}@demo.test`;
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return;
    const id = user('customer', email, f, l, '81855502' + String(i).padStart(2, '0'));
    const visits = 2 + ((i * 7) % 11);
    // Most visits in the last 60 days; Ana also has a few from 11 months ago, about to expire.
    const times = Array.from({ length: visits }, () => t0 - Math.floor(Math.random() * 60) * 864e5 - Math.floor(Math.random() * 8 * 3600e3));
    if (i === 0) times.push(t0 - 340 * 864e5, t0 - 338 * 864e5);
    times.sort((a, b) => a - b);
    times.forEach((when, v) => {
      const s = services[(v % 3 === 0 ? i : 0) % services.length];
      const { lastInsertRowid } = db.prepare(`INSERT INTO transactions (customer_id, employee_id, type, points, service_id, location_id, description, amount_cents, method, created_at)
        VALUES (?,?,'earn',1,?,?,?,?,'qr',?)`).run(id, v % 3 ? cashier : manager, s.id, locations[(i + v) % locations.length], s.name, s.price_cents || null, when);
      ledger.add(id, 1, Number(lastInsertRowid), when);
      const bal = db.prepare('SELECT points_balance FROM users WHERE id = ?').get(id).points_balance;
      const r = rewards.find((x) => x.points_cost <= bal && x.kind === 'free_wash');
      if (r && v % 11 === 10) {
        const red = db.prepare(`INSERT INTO transactions (customer_id, employee_id, type, points, reward_id, location_id, description, method, created_at)
          VALUES (?,?,'redeem',?,?,?,?,'qr',?)`).run(id, cashier, -r.points_cost, r.id, locations[i % locations.length], r.name, when + 60000);
        ledger.use(id, r.points_cost, Number(red.lastInsertRowid), when + 60000);
      }
    });
  });
});
console.log('Demo data ready. Every demo account uses the password: ' + PASSWORD);
console.log('  cashier@demo.test  (register)   manager@demo.test  (admin)   ana@demo.test  (customer)');
