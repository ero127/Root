'use strict';
// Fills the database with demo employees, customers and 60 days of visits.
// For trying the system out only. Do not run against the live database.
process.env.TZ = process.env.TZ || 'America/Los_Angeles';
const path = require('node:path');
const { open, now } = require('../server/db');
const sec = require('../server/security');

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

db.tx(() => {
  names.forEach(([f, l], i) => {
    const email = `${f.toLowerCase()}@demo.test`;
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return;
    const id = user('customer', email, f, l, '81855502' + String(i).padStart(2, '0'));
    let bal = 10; let life = 10;
    db.prepare("INSERT INTO transactions (customer_id, type, points, description, method, created_at) VALUES (?, 'bonus', 10, 'Welcome bonus', 'system', ?)").run(id, t0 - 70 * 864e5);
    const visits = 2 + ((i * 7) % 11);
    for (let v = 0; v < visits; v++) {
      const when = t0 - Math.floor(Math.random() * 60) * 864e5 - Math.floor(Math.random() * 8 * 3600e3);
      const s = services[(v % 3 === 0 ? i : 0) % services.length];
      bal += s.points; life += s.points;
      db.prepare(`INSERT INTO transactions (customer_id, employee_id, type, points, service_id, location_id, description, amount_cents, method, created_at)
        VALUES (?,?,'earn',?,?,?,?,?,'qr',?)`).run(id, v % 3 ? cashier : manager, s.points, s.id, locations[(i + v) % locations.length], s.name, s.price_cents || null, when);
      const r = rewards.find((x) => x.points_cost <= bal && x.kind === 'free_wash');
      if (r && v % 4 === 3) {
        bal -= r.points_cost;
        db.prepare(`INSERT INTO transactions (customer_id, employee_id, type, points, reward_id, location_id, description, method, created_at)
          VALUES (?,?,'redeem',?,?,?,?,'qr',?)`).run(id, cashier, -r.points_cost, r.id, locations[i % locations.length], r.name, when + 60000);
      }
    }
    db.prepare('UPDATE users SET points_balance = ?, lifetime_points = ? WHERE id = ?').run(bal, life, id);
  });
});
console.log('Demo data ready. Every demo account uses the password: ' + PASSWORD);
console.log('  cashier@demo.test  (register)   manager@demo.test  (admin)   ana@demo.test  (customer)');
