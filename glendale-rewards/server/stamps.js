'use strict';
// The stamp ledger. Every stamp is its own row with the date it was earned and the date it
// expires (stamp_expiry_months later, if unused). Free washes use the oldest stamps first.
// users.points_balance is a cached count of a customer's live stamps, recomputed after every change.
const { addMonths } = require('./db');

function createLedger(db) {
  const live = (customerId) => db.prepare(`SELECT * FROM stamps WHERE customer_id = ? AND used_at IS NULL AND expired_at IS NULL
    ORDER BY COALESCE(expires_at, 9e15), earned_at, id`).all(customerId);

  function recompute(customerId, t = Date.now()) {
    db.prepare(`UPDATE users SET points_balance = (SELECT COUNT(*) FROM stamps WHERE customer_id = ?1 AND used_at IS NULL AND expired_at IS NULL),
      updated_at = ?2 WHERE id = ?1`).run(customerId, t);
  }

  // New stamps from a transaction (a visit, a paper card transfer, a bonus or an adjustment).
  function add(customerId, n, txId, t = Date.now()) {
    const months = db.settingInt('stamp_expiry_months');
    const ins = db.prepare('INSERT INTO stamps (customer_id, source_tx_id, earned_at, expires_at) VALUES (?,?,?,?)');
    for (let i = 0; i < n; i++) ins.run(customerId, txId, t, months > 0 ? addMonths(t, months) : null);
    db.prepare('UPDATE users SET lifetime_points = lifetime_points + ? WHERE id = ?').run(n, customerId);
    recompute(customerId, t);
  }

  // Use n stamps, oldest (closest to expiring) first. Returns false if there aren't enough.
  function use(customerId, n, txId, t = Date.now()) {
    const rows = live(customerId).slice(0, n);
    if (rows.length < n) return false;
    const mark = db.prepare('UPDATE stamps SET used_at = ?, used_tx_id = ? WHERE id = ?');
    for (const r of rows) mark.run(t, txId, r.id);
    recompute(customerId, t);
    return true;
  }

  // Expire stamps whose 12 months are up. Returns the ids of customers who lost stamps.
  // Must run inside a transaction (db.tx).
  function expireDue(customerId = null, t = Date.now()) {
    const due = db.prepare(`SELECT * FROM stamps WHERE used_at IS NULL AND expired_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ?
      ${customerId ? 'AND customer_id = ?' : ''} ORDER BY customer_id, earned_at`).all(...(customerId ? [t, customerId] : [t]));
    const byCustomer = new Map();
    for (const s of due) (byCustomer.get(s.customer_id) || byCustomer.set(s.customer_id, []).get(s.customer_id)).push(s);
    for (const [cid, rows] of byCustomer) {
      const first = new Date(rows[0].earned_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      const desc = rows.length === 1 ? `1 stamp expired (earned ${first})` : `${rows.length} stamps expired (oldest earned ${first})`;
      const { lastInsertRowid } = db.prepare(`INSERT INTO transactions (customer_id, type, points, description, method, created_at)
        VALUES (?, 'expire', ?, ?, 'system', ?)`).run(cid, -rows.length, desc, t);
      const mark = db.prepare('UPDATE stamps SET expired_at = ?, expire_tx_id = ? WHERE id = ?');
      for (const r of rows) mark.run(t, Number(lastInsertRowid), r.id);
      recompute(cid, t);
    }
    return [...byCustomer.keys()];
  }

  // Undo the stamp effect of a transaction. Returns an error message, or null when done.
  function reverse(tx, t = Date.now()) {
    if (tx.type === 'expire') return 'Expired stamps can\'t be voided. Use "Adjust stamps" to give stamps back.';
    if (tx.points > 0) {
      const rows = db.prepare('SELECT * FROM stamps WHERE source_tx_id = ?').all(tx.id);
      if (rows.length !== tx.points || rows.some((r) => r.used_at || r.expired_at)) {
        return 'Can\'t void: these stamps were already used for a free wash or have expired. Use "Adjust stamps" instead.';
      }
      db.prepare('DELETE FROM stamps WHERE source_tx_id = ?').run(tx.id);
      db.prepare('UPDATE users SET lifetime_points = MAX(0, lifetime_points - ?) WHERE id = ?').run(tx.points, tx.customer_id);
    } else if (tx.points < 0) {
      db.prepare('UPDATE stamps SET used_at = NULL, used_tx_id = NULL WHERE used_tx_id = ?').run(tx.id);
      expireDue(tx.customer_id, t); // a returned stamp may have passed its date meanwhile
    }
    recompute(tx.customer_id, t);
    return null;
  }

  // What the customer sees: live stamps (oldest first) and the next one to expire.
  function summary(customerId) {
    const rows = live(customerId);
    const next = rows.find((r) => r.expires_at);
    const sameDay = next ? rows.filter((r) => r.expires_at && new Date(r.expires_at).toDateString() === new Date(next.expires_at).toDateString()).length : 0;
    return {
      stamps: rows.map((r) => ({ earnedAt: r.earned_at, expiresAt: r.expires_at })),
      nextExpiry: next ? { at: next.expires_at, count: sameDay } : null,
    };
  }

  return { add, use, expireDue, reverse, summary, recompute };
}

module.exports = { createLedger };
