'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const sec = require('./security');
const { now } = require('./db');
const { createLedger } = require('./stamps');
const { createWallet } = require('./wallet');

const ROLE_RANK = { customer: 0, cashier: 1, manager: 2, owner: 3 };
const STAFF_ROLES = ['cashier', 'manager', 'owner'];
const COOKIE = 'gcw_session';
const CUSTOMER_SESSION_MS = 30 * 24 * 3600 * 1000;
const STAFF_SESSION_MS = 12 * 3600 * 1000;
const CASHIER_SELF_VOID_MS = 10 * 60 * 1000;
const LOCK_AFTER_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- input helpers ----------
function str(v, { max = 200, required = false, label = 'Field' } = {}) {
  const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  if (required && !s) fail(400, `${label} is required.`);
  if (s.length > max) fail(400, `${label} is too long.`);
  return s;
}
function int(v, { min = -Infinity, max = Infinity, label = 'Value' } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(400, `${label} must be a whole number${Number.isFinite(min) ? ` from ${min}` : ''}${Number.isFinite(max) ? ` to ${max}` : ''}.`);
  return n;
}
function email(v) {
  const e = str(v, { max: 254, required: true, label: 'Email' }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail(400, 'Please enter a valid email address.');
  return e;
}
function phone(v, required = false) {
  const digits = String(v ?? '').replace(/\D/g, '');
  if (!digits) { if (required) fail(400, 'Phone number is required.'); return null; }
  const d = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits;
  if (d.length !== 10) fail(400, 'Please enter a 10-digit phone number.');
  return d;
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
const fullName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ');

function createApp({ db, qrSecret, secureCookies = false, trustProxy = false, publicUrl = null, walletEnv = process.env, log = console }) {
  const app = express();
  const ledger = createLedger(db);
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);

  const loginLimiter = sec.rateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
  const signupLimiter = sec.rateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
  const scanLimiter = sec.rateLimiter({ windowMs: 60 * 1000, max: 60 });

  app.use(sec.securityHeaders);
  app.use(express.json({ limit: '20kb' }));

  // ---------- sessions ----------
  app.use((req, res, next) => {
    req.user = null;
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      const row = db.prepare(`
        SELECT u.* , s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?`).get(sec.sha256(token), now());
      if (row && row.active) req.user = row;
    }
    next();
  });

  function startSession(res, req, user) {
    const token = sec.newToken();
    const ttl = user.role === 'customer' ? CUSTOMER_SESSION_MS : STAFF_SESSION_MS;
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, ip) VALUES (?,?,?,?,?,?)')
      // Customers' IP address and phone/browser details are not kept; employees' are, for fraud checks.
      .run(sec.sha256(token), user.id, now(), now() + ttl,
        user.role === 'customer' ? null : str(req.get('User-Agent'), { max: 300 }).slice(0, 300),
        user.role === 'customer' ? null : req.ip);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: ttl, path: '/' });
  }

  const requireRole = (minRole) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    if (ROLE_RANK[req.user.role] < ROLE_RANK[minRole]) return res.status(403).json({ error: 'You do not have permission to do that.' });
    next();
  };
  const requireCustomer = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    if (req.user.role !== 'customer') return res.status(403).json({ error: 'This page is for rewards members.' });
    next();
  };

  // ---------- shared domain logic ----------
  const activeRewards = () => db.prepare('SELECT * FROM rewards WHERE active = 1 ORDER BY points_cost, sort_order').all();
  const activeLocations = () => db.prepare('SELECT * FROM locations WHERE active = 1 ORDER BY sort_order, id').all();
  const locationView = (l) => ({ id: l.id, name: l.name, address: l.address, phone: l.phone, latitude: l.latitude ?? null, longitude: l.longitude ?? null });
  const coord = (v, max, label) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > max) fail(400, `${label} must be a number between -${max} and ${max}.`);
    return Math.round(n * 1e6) / 1e6;
  };
  // Every staff transaction records which location it happened at.
  function pickLocation(v) {
    const locs = activeLocations();
    if (v == null || v === '') {
      if (locs.length === 1) return locs[0].id;
      fail(400, 'Choose which location you are working at (top of the register).');
    }
    const id = int(v, { min: 1, label: 'Location' });
    if (!locs.some((l) => l.id === id)) fail(400, 'That location is not active. Choose your location again.');
    return id;
  }
  // Every visit earns exactly one stamp, whatever wash was bought.
  const STAMPS_PER_VISIT = 1;
  // The digital punch card: one box per stamp; the cheapest free wash is the last box.
  function stampCard(balance) {
    const per = 1;
    const free = db.prepare("SELECT * FROM rewards WHERE active = 1 AND kind = 'free_wash' ORDER BY points_cost LIMIT 1").get();
    if (!free) return null;
    const paid = Math.max(1, Math.min(19, Math.round(free.points_cost / per)));
    const ready = Math.floor(balance / free.points_cost);
    const leftover = balance - ready * free.points_cost;
    return {
      boxes: paid + 1, filled: ready ? paid : Math.min(paid, Math.floor(leftover / per)),
      partial: ready ? 0 : (leftover % per) / per, freeReady: ready,
      rewardId: free.id, rewardName: free.name, rewardCost: free.points_cost,
    };
  }
  // ---------- phone wallet cards ----------
  const baseUrl = (publicUrl || '').replace(/\/$/, '');
  function describeForWallet(user) {
    const st = db.getSettings();
    const card = stampCard(user.points_balance);
    const sum = ledger.summary(user.id);
    const paid = card ? card.boxes - 1 : 9;
    const free = card ? card.freeReady : 0;
    const onCard = card ? (free ? paid : card.filled) : user.points_balance;
    const toGo = card && !free ? paid - card.filled : 0;
    const exp = sum.nextExpiry ? `${sum.nextExpiry.count} stamp${sum.nextExpiry.count === 1 ? '' : 's'} expire${sum.nextExpiry.count === 1 ? 's' : ''} ${new Date(sum.nextExpiry.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : 'None';
    return {
      businessName: st.business_name, programName: st.program_name, name: fullName(user),
      memberDisplay: String(user.member_number).replace(/(\d{4})(\d{4})(\d{2})/, '$1 $2 $3'),
      walletCode: sec.createWalletToken(qrSecret, { memberNumber: user.member_number, qrVersion: user.qr_version }),
      walletAuth: sec.walletAuthToken(qrSecret, user.member_number),
      stamps: user.points_balance, freeReady: free, paidStamps: paid,
      headerValue: `${onCard}/${paid}`,
      primaryLabel: free ? 'FREE WASH READY' : 'NEXT FREE WASH',
      primaryValue: free ? (card.rewardName || 'Free wash') : `${toGo} stamp${toGo === 1 ? '' : 's'} to go`,
      // Shown on the iPhone lock screen when the customer is near a car wash.
      nearbyText: free
        ? `🎉 Your free ${card ? card.rewardName.replace(/^Free\s+/i, '').toLowerCase() : 'wash'} is ready! Stop in at ${st.business_name}.`
        : `🚗 Only ${toGo} more stamp${toGo === 1 ? '' : 's'} to your free wash at ${st.business_name}!`,
      nextExpiry: exp,
      expiryRule: st.stamp_expiry_months && st.stamp_expiry_months !== '0'
        ? `Each stamp is good for ${st.stamp_expiry_months} months from the day you earn it.` : 'Stamps never expire.',
      rewardShort: card ? card.rewardName.replace(/^Free\s+/i, '').toLowerCase() : 'regular wash',
      appUrl: baseUrl + '/app', termsUrl: baseUrl + '/terms',
      locations: activeLocations().map(locationView),
    };
  }
  const wallet = createWallet({ db, env: walletEnv, publicUrl: baseUrl, describe: describeForWallet, log });

  const activeServices = () => db.prepare('SELECT * FROM services WHERE active = 1 ORDER BY sort_order, price_cents').all();

  function publicUser(u) {
    return {
      id: u.id, role: u.role, email: u.email, phone: u.phone,
      firstName: u.first_name, lastName: u.last_name, name: fullName(u),
      memberNumber: u.member_number, points: u.points_balance, lifetimePoints: u.lifetime_points,
      marketingOptIn: !!u.marketing_opt_in, active: !!u.active,
      createdAt: u.created_at, lastLoginAt: u.last_login_at,
      homeLocationId: u.home_location_id || null,
    };
  }

  function rewardView(r, balance) {
    return {
      id: r.id, name: r.name, description: r.description, kind: r.kind, pointsCost: r.points_cost,
      available: balance >= r.points_cost, pointsNeeded: Math.max(0, r.points_cost - balance),
    };
  }

  function customerStats(customerId) {
    const visits = db.prepare(`SELECT COUNT(*) n, MAX(created_at) last FROM transactions
      WHERE customer_id = ? AND type = 'earn' AND voided_at IS NULL`).get(customerId);
    const today = db.prepare(`SELECT COUNT(*) n FROM transactions
      WHERE customer_id = ? AND type = 'earn' AND voided_at IS NULL AND created_at >= ?`).get(customerId, startOfToday());
    const redeemed = db.prepare(`SELECT COUNT(*) n FROM transactions
      WHERE customer_id = ? AND type = 'redeem' AND voided_at IS NULL`).get(customerId);
    return { totalVisits: visits.n, lastVisitAt: visits.last, visitsToday: today.n, rewardsRedeemed: redeemed.n };
  }

  function txView(t) {
    return {
      id: t.id, type: t.type, points: t.points, description: t.description, note: t.note,
      method: t.method, amountCents: t.amount_cents, createdAt: t.created_at,
      voided: !!t.voided_at, voidedAt: t.voided_at, voidReason: t.void_reason,
      customerId: t.customer_id, customerName: t.customer_name, memberNumber: t.member_number,
      employeeId: t.employee_id, employeeName: t.employee_name,
      locationId: t.location_id, locationName: t.location_name,
    };
  }
  const TX_SELECT = `SELECT t.*, (c.first_name || ' ' || c.last_name) customer_name, c.member_number,
      (e.first_name || ' ' || e.last_name) employee_name, l.name location_name
    FROM transactions t JOIN users c ON c.id = t.customer_id LEFT JOIN users e ON e.id = t.employee_id
    LEFT JOIN locations l ON l.id = t.location_id`;

  function loadCustomer(id) {
    const c = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'customer'").get(id);
    if (!c) fail(404, 'Customer not found.');
    return c;
  }

  // Resolve who the staff member is acting on: a live QR code, or (if allowed) a manual lookup.
  function resolveTarget(req, { manualMinRole = 'manager' } = {}) {
    const { code, customerId } = req.body || {};
    const fresh = (c) => { db.tx(() => ledger.expireDue(c.id)); return db.prepare('SELECT * FROM users WHERE id = ?').get(c.id); };
    if (typeof code === 'string' && code.trim().startsWith('GCW2.')) {
      const parsed = sec.parseWalletToken(qrSecret, code);
      if (parsed.error) fail(400, parsed.error);
      const c = db.prepare("SELECT * FROM users WHERE member_number = ? AND role = 'customer'").get(parsed.memberNumber);
      if (!c) fail(404, 'No rewards member matches this card.');
      if (!c.active) fail(403, 'This rewards account is disabled. Please see a manager.');
      if (c.qr_version !== parsed.qrVersion) fail(400, 'This wallet card was replaced. Ask the customer to open their rewards page.');
      return { customer: fresh(c), nonce: null, method: 'wallet', requestedRewardId: null };
    }
    if (code) {
      const parsed = sec.parseQrToken(qrSecret, code, db.settingInt('qr_ttl_seconds') || 300);
      if (parsed.error) fail(400, parsed.error);
      const c = db.prepare("SELECT * FROM users WHERE member_number = ? AND role = 'customer'").get(parsed.memberNumber);
      if (!c) fail(404, 'No rewards member matches this code.');
      if (!c.active) fail(403, 'This rewards account is disabled. Please see a manager.');
      if (c.qr_version !== parsed.qrVersion) fail(400, 'This QR code was revoked. Ask the customer to refresh it.');
      if (db.prepare('SELECT 1 FROM used_qr_nonces WHERE nonce = ?').get(parsed.nonce)) {
        fail(409, 'This QR code was already used. Ask the customer to show a fresh code.');
      }
      return { customer: fresh(c), nonce: parsed.nonce, method: 'qr', requestedRewardId: parsed.rewardId };
    }
    if (customerId != null) {
      const manualAllowed = ROLE_RANK[req.user.role] >= ROLE_RANK[manualMinRole] ||
        (manualMinRole === 'manager' && req.user.role === 'cashier' && db.setting('cashier_manual_entry') === '1');
      if (!manualAllowed) fail(403, 'Manual lookups need a manager. Please scan the customer\'s QR code.');
      const c = loadCustomer(int(customerId, { min: 1, label: 'Customer' }));
      if (!c.active) fail(403, 'This rewards account is disabled.');
      return { customer: fresh(c), nonce: null, method: 'manual', requestedRewardId: null };
    }
    fail(400, 'Scan the customer\'s QR code first.');
  }

  function burnNonce(nonce) {
    if (!nonce) return;
    try {
      db.prepare('INSERT INTO used_qr_nonces (nonce, used_at) VALUES (?, ?)').run(nonce, now());
    } catch {
      fail(409, 'This QR code was already used. Ask the customer to show a fresh code.');
    }
  }

  // Staff cannot earn or redeem on a customer account that shares their phone number.
  function guardSelfDealing(employee, customer) {
    if (employee.phone && employee.phone === customer.phone) {
      fail(403, 'Employees cannot issue or redeem points on their own rewards account. Please ask another employee.');
    }
  }

  function staffCustomerView(c, requestedRewardId) {
    const rewards = activeRewards().map((r) => rewardView(r, c.points_balance));
    const stats = customerStats(c.id);
    const cooldownMin = db.settingInt('earn_cooldown_minutes');
    const maxPerDay = db.settingInt('max_earns_per_day');
    let earnBlockedReason = null;
    if (stats.lastVisitAt && cooldownMin > 0 && now() - stats.lastVisitAt < cooldownMin * 60000) {
      const mins = Math.ceil((cooldownMin * 60000 - (now() - stats.lastVisitAt)) / 60000);
      earnBlockedReason = `Points were added ${Math.floor((now() - stats.lastVisitAt) / 60000)} min ago. Next earn allowed in ${mins} min.`;
    } else if (maxPerDay > 0 && stats.visitsToday >= maxPerDay) {
      earnBlockedReason = `Daily limit reached (${maxPerDay} washes per day).`;
    }
    return {
      customer: {
        id: c.id, name: fullName(c), firstName: c.first_name, memberNumber: c.member_number,
        points: c.points_balance, lifetimePoints: c.lifetime_points, memberSince: c.created_at, ...stats,
      },
      requestedReward: requestedRewardId ? rewards.find((r) => r.id === requestedRewardId) || null : null,
      rewards,
      services: activeServices().map((s) => ({ id: s.id, name: s.name, priceCents: s.price_cents})),
      earnBlockedReason,
      nextExpiry: ledger.summary(c.id).nextExpiry,
    };
  }

  // ---------- API: auth ----------
  const api = express.Router();
  api.use(sec.csrfGuard);

  api.post('/auth/signup', (req, res) => {
    if (!signupLimiter(req.ip)) fail(429, 'Too many sign-ups from this device. Please try again later.');
    const b = req.body || {};
    const firstName = str(b.firstName, { max: 60, required: true, label: 'First name' });
    const lastName = str(b.lastName, { max: 60, required: true, label: 'Last name' });
    const em = email(b.email);
    const ph = phone(b.phone, true);
    const pwProblem = sec.passwordProblem(b.password);
    if (pwProblem) fail(400, pwProblem);
    if (!b.agree) fail(400, 'Please accept the program terms to join.');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(em)) fail(409, 'An account with this email already exists. Try signing in.');
    if (db.prepare("SELECT 1 FROM users WHERE phone = ? AND role = 'customer'").get(ph)) fail(409, 'An account with this phone number already exists. Try signing in.');

    const user = db.tx(() => {
      let member;
      do { member = sec.newMemberNumber(); } while (db.prepare('SELECT 1 FROM users WHERE member_number = ?').get(member));
      const t = now();
      const { lastInsertRowid: id } = db.prepare(`INSERT INTO users
        (role, email, phone, first_name, last_name, password_hash, member_number, marketing_opt_in, last_login_at, created_at, updated_at)
        VALUES ('customer',?,?,?,?,?,?,?,?,?,?)`)
        .run(em, ph, firstName, lastName, sec.hashPassword(b.password), member, b.marketingOptIn ? 1 : 0, t, t, t);
      const bonus = db.settingInt('signup_bonus');
      if (bonus > 0) {
        const { lastInsertRowid: txId } = db.prepare(`INSERT INTO transactions (customer_id, type, points, description, method, created_at)
          VALUES (?, 'bonus', ?, 'Welcome bonus', 'system', ?)`).run(id, bonus, t);
        ledger.add(Number(id), bonus, Number(txId), t);
      }
      db.audit(id, 'customer.signup', id, {}, req.ip);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    });
    startSession(res, req, user);
    res.status(201).json({ user: publicUser(user) });
  });

  api.post('/auth/login', (req, res) => {
    if (!loginLimiter(req.ip)) fail(429, 'Too many sign-in attempts. Please wait 15 minutes and try again.');
    const em = str(req.body?.email, { max: 254, required: true, label: 'Email' }).toLowerCase();
    const pw = String(req.body?.password ?? '');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(em);
    if (user?.locked_until && user.locked_until > now()) {
      sec.verifyPassword(pw, sec.DUMMY_HASH);
      fail(429, 'This account is temporarily locked after too many failed attempts. Try again in 15 minutes.');
    }
    const ok = sec.verifyPassword(pw, user ? user.password_hash : sec.DUMMY_HASH);
    if (!user || !ok) {
      if (user) {
        const fails = user.failed_logins + 1;
        db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
          .run(fails >= LOCK_AFTER_FAILS ? 0 : fails, fails >= LOCK_AFTER_FAILS ? now() + LOCK_MS : null, user.id);
        if (fails >= LOCK_AFTER_FAILS) db.audit(user.id, 'auth.locked', user.id, {}, req.ip);
      }
      fail(401, 'Incorrect email or password.');
    }
    if (!user.active) fail(403, 'This account is disabled. Please contact Glendale Car Wash.');
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), user.id);
    if (user.role !== 'customer') db.audit(user.id, 'staff.login', user.id, {}, req.ip);
    startSession(res, req, user);
    res.json({ user: publicUser(user) });
  });

  api.post('/auth/logout', (req, res) => {
    if (req.user) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.user.token_hash);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  api.get('/auth/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    res.json({ user: publicUser(req.user) });
  });

  // QR code for the counter sign: links to this site's sign-up page.
  api.get('/public/signup-qr', async (req, res) => {
    const url = `${req.protocol}://${req.get('host')}/signup`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#10284a', light: '#ffffff' } });
    res.json({ url, svg });
  });

  api.get('/public/program', (req, res) => {
    const s = db.getSettings();
    res.json({
      businessName: s.business_name, programName: s.program_name, website: s.business_website,
      signupBonus: parseInt(s.signup_bonus, 10) || 0, stampExpiryMonths: parseInt(s.stamp_expiry_months, 10) || 0,
      locations: activeLocations().map(locationView), stampCard: stampCard(0),
      services: activeServices().map((x) => ({ name: x.name, priceCents: x.price_cents })),
      rewards: activeRewards().map((r) => ({ name: r.name, description: r.description, pointsCost: r.points_cost, kind: r.kind })),
    });
  });

  // ---------- API: customer ----------
  api.get('/me/dashboard', requireCustomer, (req, res) => {
    const lost = db.tx(() => ledger.expireDue(req.user.id));
    if (lost.length) wallet.sync(req.user.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const rewards = activeRewards().map((r) => rewardView(r, u.points_balance));
    const next = rewards.find((r) => !r.available) || null;
    const prevCost = next ? Math.max(0, ...rewards.filter((r) => r.pointsCost < next.pointsCost).map((r) => r.pointsCost)) : 0;
    const recent = db.prepare(`${TX_SELECT} WHERE t.customer_id = ? ORDER BY t.created_at DESC LIMIT 10`).all(u.id).map(txView);
    res.json({
      user: publicUser(u),
      stats: customerStats(u.id),
      rewards,
      nextReward: next && { ...next, progress: Math.min(1, u.points_balance / next.pointsCost), fromPoints: prevCost },
      stampCard: stampCard(u.points_balance),
      locations: activeLocations().map(locationView),
      services: activeServices().map((s) => ({ name: s.name, priceCents: s.price_cents })),
      recent: recent.map(({ employeeId, employeeName, ...rest }) => rest),
      program: { name: db.setting('program_name'), stampExpiryMonths: db.settingInt('stamp_expiry_months') },
      stampDates: ledger.summary(u.id),
      wallet: { apple: wallet.apple.enabled, google: wallet.google.enabled },
    });
  });

  // Phone wallet cards (no app to download: the pass opens in Apple Wallet / Google Wallet).
  api.get('/me/wallet/apple', requireCustomer, (req, res) => {
    if (!wallet.apple.enabled) fail(404, 'Apple Wallet cards are not set up yet.');
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.set('Content-Type', 'application/vnd.apple.pkpass');
    res.set('Content-Disposition', 'attachment; filename="classic-rewards.pkpass"');
    res.set('Cache-Control', 'no-store');
    res.send(wallet.applePass(u));
  });
  api.get('/me/wallet/google', requireCustomer, (req, res) => {
    if (!wallet.google.enabled) fail(404, 'Google Wallet cards are not set up yet.');
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.set('Cache-Control', 'no-store');
    res.redirect(302, wallet.googleSaveUrl(u));
  });

  api.get('/me/transactions', requireCustomer, (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const rows = db.prepare(`${TX_SELECT} WHERE t.customer_id = ? ORDER BY t.created_at DESC LIMIT 50 OFFSET ?`)
      .all(req.user.id, (page - 1) * 50).map(txView).map(({ employeeId, employeeName, ...rest }) => rest);
    res.json({ transactions: rows, page });
  });

  api.get('/me/qr', requireCustomer, async (req, res) => {
    const u = req.user;
    let rewardId = null;
    let reward = null;
    if (req.query.reward) {
      rewardId = int(req.query.reward, { min: 1, label: 'Reward' });
      const r = db.prepare('SELECT * FROM rewards WHERE id = ? AND active = 1').get(rewardId);
      if (!r) fail(404, 'That reward is no longer available.');
      if (u.points_balance < r.points_cost) fail(400, `You need ${r.points_cost - u.points_balance} more stamp${r.points_cost - u.points_balance === 1 ? '' : 's'} for this reward.`);
      reward = rewardView(r, u.points_balance);
    }
    const ttl = db.settingInt('qr_ttl_seconds') || 300;
    const { token, issuedAt } = sec.createQrToken(qrSecret, { memberNumber: u.member_number, qrVersion: u.qr_version, rewardId });
    const svg = await QRCode.toString(token, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#0b1f3a', light: '#ffffff' } });
    res.set('Cache-Control', 'no-store');
    res.json({ svg, expiresAt: issuedAt + ttl * 1000, refreshInSeconds: Math.max(30, Math.floor(ttl / 2)), memberNumber: u.member_number, reward });
  });

  api.patch('/me', requireCustomer, (req, res) => {
    const b = req.body || {};
    const firstName = str(b.firstName, { max: 60, required: true, label: 'First name' });
    const lastName = str(b.lastName, { max: 60, required: true, label: 'Last name' });
    const ph = phone(b.phone, true);
    if (db.prepare("SELECT 1 FROM users WHERE phone = ? AND role = 'customer' AND id != ?").get(ph, req.user.id)) {
      fail(409, 'Another account already uses this phone number.');
    }
    db.prepare('UPDATE users SET first_name = ?, last_name = ?, phone = ?, marketing_opt_in = ?, updated_at = ? WHERE id = ?')
      .run(firstName, lastName, ph, b.marketingOptIn ? 1 : 0, now(), req.user.id);
    wallet.sync(req.user.id);
    res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });

  api.post('/me/password', requireRole('customer'), (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!sec.verifyPassword(String(currentPassword ?? ''), req.user.password_hash)) fail(400, 'Your current password is incorrect.');
    const p = sec.passwordProblem(newPassword);
    if (p) fail(400, p);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(sec.hashPassword(newPassword), now(), req.user.id);
    // Sign out every other device.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.user.token_hash);
    db.audit(req.user.id, 'user.password_changed', req.user.id, {}, req.ip);
    res.json({ ok: true });
  });

  // ---------- API: staff (cashier scanner) ----------
  const staff = express.Router();
  staff.use(requireRole('cashier'));
  staff.use((req, res, next) => {
    if (!scanLimiter(`u${req.user.id}`)) return res.status(429).json({ error: 'Too many requests. Slow down a moment.' });
    next();
  });

  staff.get('/context', (req, res) => {
    res.json({
      user: publicUser(req.user),
      canManualLookup: req.user.role !== 'cashier' || db.setting('cashier_manual_entry') === '1',
      locations: activeLocations().map(locationView),
      services: activeServices().map((s) => ({ id: s.id, name: s.name, priceCents: s.price_cents })),
    });
  });

  // The register scanned its location sticker.
  staff.post('/location-code', (req, res) => {
    const id = sec.parseLocationToken(qrSecret, req.body?.code);
    const loc = id && activeLocations().find((l) => l.id === id);
    if (!loc) fail(400, 'This location code is not valid. Print a new one from Admin → Locations.');
    res.json({ location: locationView(loc) });
  });

  staff.post('/scan', (req, res) => {
    const t = resolveTarget(req);
    res.json(staffCustomerView(t.customer, t.requestedRewardId));
  });

  staff.get('/search', (req, res) => {
    if (req.user.role === 'cashier' && db.setting('cashier_manual_entry') !== '1') fail(403, 'Manual lookups need a manager.');
    const q = str(req.query.q, { max: 100 });
    const digits = q.replace(/\D/g, '');
    if (q.length < 3) return res.json({ results: [] });
    const rows = db.prepare(`SELECT * FROM users WHERE role = 'customer' AND (
        member_number = ? OR (? != '' AND phone LIKE ?) OR email LIKE ? OR (first_name || ' ' || last_name) LIKE ?)
      ORDER BY last_name LIMIT 10`)
      .all(digits, digits.length >= 4 ? digits : '', `%${digits}%`, `%${q}%`, `%${q}%`);
    res.json({ results: rows.map((c) => ({ id: c.id, name: fullName(c), memberNumber: c.member_number, phoneLast4: c.phone ? c.phone.slice(-4) : '', points: c.points_balance, active: !!c.active })) });
  });

  staff.post('/lookup/:id', (req, res) => {
    req.body = { customerId: req.params.id };
    const t = resolveTarget(req);
    db.audit(req.user.id, 'staff.manual_lookup', t.customer.id, {}, req.ip);
    res.json(staffCustomerView(t.customer, null));
  });

  staff.post('/earn', (req, res) => {
    const target = resolveTarget(req);
    const serviceId = int(req.body.serviceId, { min: 1, label: 'Wash package' });
    const locationId = pickLocation(req.body.locationId);
    const result = db.tx(() => {
      const c = db.prepare('SELECT * FROM users WHERE id = ?').get(target.customer.id);
      guardSelfDealing(req.user, c);
      const svc = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId);
      if (!svc) fail(404, 'That wash package is not available.');
      const view = staffCustomerView(c, null);
      if (view.earnBlockedReason) fail(429, view.earnBlockedReason);
      burnNonce(target.nonce);
      const t = now();
      const { lastInsertRowid } = db.prepare(`INSERT INTO transactions
        (customer_id, employee_id, type, points, service_id, location_id, description, amount_cents, method, created_at)
        VALUES (?,?,'earn',?,?,?,?,?,?,?)`).run(c.id, req.user.id, STAMPS_PER_VISIT, svc.id, locationId, svc.name, svc.price_cents || null, target.method, t);
      ledger.add(c.id, STAMPS_PER_VISIT, Number(lastInsertRowid), t);
      db.audit(req.user.id, 'points.earn', c.id, { txId: Number(lastInsertRowid), stamps: STAMPS_PER_VISIT, method: target.method }, req.ip);
      return { txId: Number(lastInsertRowid), stampsAdded: STAMPS_PER_VISIT, service: svc.name };
    });
    wallet.sync(target.customer.id);
    const c = loadCustomer(target.customer.id);
    res.json({ ...result, ...staffCustomerView(c, null) });
  });

  staff.post('/redeem', (req, res) => {
    // Redemptions without a live QR code always require a manager.
    const target = resolveTarget(req, { manualMinRole: 'manager' });
    if (target.method === 'manual' && ROLE_RANK[req.user.role] < ROLE_RANK.manager) fail(403, 'Redeeming without a QR code needs a manager.');
    if (target.method === 'wallet' && ROLE_RANK[req.user.role] < ROLE_RANK.manager) {
      fail(403, 'A free wash needs the live code from the customer\'s rewards page (the wallet card only adds stamps). They can tap "Open your rewards page" on the back of the wallet card.');
    }
    const rewardId = int(req.body.rewardId, { min: 1, label: 'Reward' });
    const locationId = pickLocation(req.body.locationId);
    const result = db.tx(() => {
      const c = db.prepare('SELECT * FROM users WHERE id = ?').get(target.customer.id);
      guardSelfDealing(req.user, c);
      const r = db.prepare('SELECT * FROM rewards WHERE id = ? AND active = 1').get(rewardId);
      if (!r) fail(404, 'That reward is not available.');
      if (c.points_balance < r.points_cost) fail(400, `Not enough stamps. ${c.first_name} needs ${r.points_cost - c.points_balance} more.`);
      burnNonce(target.nonce);
      const t = now();
      const { lastInsertRowid } = db.prepare(`INSERT INTO transactions
        (customer_id, employee_id, type, points, reward_id, location_id, description, method, created_at)
        VALUES (?,?,'redeem',?,?,?,?,?,?)`).run(c.id, req.user.id, -r.points_cost, r.id, locationId, r.name, target.method, t);
      if (!ledger.use(c.id, r.points_cost, Number(lastInsertRowid), t)) fail(400, 'Not enough stamps.');
      db.audit(req.user.id, 'points.redeem', c.id, { txId: Number(lastInsertRowid), rewardId: r.id, points: -r.points_cost, method: target.method }, req.ip);
      return { txId: Number(lastInsertRowid), pointsUsed: r.points_cost, reward: r.name };
    });
    wallet.sync(target.customer.id);
    const c = loadCustomer(target.customer.id);
    res.json({ ...result, ...staffCustomerView(c, null) });
  });

  staff.get('/recent', (req, res) => {
    const rows = db.prepare(`${TX_SELECT} WHERE t.employee_id = ? AND t.created_at > ? ORDER BY t.created_at DESC LIMIT 25`)
      .all(req.user.id, now() - STAFF_SESSION_MS).map(txView);
    res.json({ transactions: rows, selfVoidMinutes: CASHIER_SELF_VOID_MS / 60000 });
  });

  // Undo a mistake. Cashiers: only their own, within 10 minutes. Managers/owners: anything.
  function voidTransaction(req, txId, reason) {
    return db.tx(() => {
      const t = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId);
      if (!t) fail(404, 'Transaction not found.');
      if (t.voided_at) fail(409, 'This transaction was already voided.');
      if (req.user.role === 'cashier') {
        if (t.employee_id !== req.user.id || now() - t.created_at > CASHIER_SELF_VOID_MS) {
          fail(403, 'Cashiers can only undo their own transactions within 10 minutes. Please ask a manager.');
        }
      }
      const c = db.prepare('SELECT * FROM users WHERE id = ?').get(t.customer_id);
      const problem = ledger.reverse(t, now());
      if (problem) fail(409, problem);
      db.prepare('UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?').run(now(), req.user.id, reason, t.id);
      db.audit(req.user.id, 'transaction.void', c.id, { txId: t.id, points: t.points, reason }, req.ip);
      return { ok: true, customerId: c.id };
    });
  }

  staff.post('/transactions/:id/void', (req, res) => {
    const reason = str(req.body?.reason, { max: 300, required: true, label: 'Reason' });
    const out = voidTransaction(req, int(req.params.id, { min: 1 }), reason);
    wallet.sync(out.customerId);
    res.json({ ok: true });
  });

  // ---------- API: admin ----------
  const admin = express.Router();
  admin.use(requireRole('manager'));
  const ownerOnly = requireRole('owner');

  admin.get('/stats', (req, res) => {
    const day = 86400000;
    const t0 = startOfToday();
    const q = (sql, ...a) => db.prepare(sql).get(...a);
    const members = q("SELECT COUNT(*) n, COALESCE(SUM(points_balance),0) pts FROM users WHERE role = 'customer'");
    const newMembers30 = q("SELECT COUNT(*) n FROM users WHERE role='customer' AND created_at >= ?", now() - 30 * day).n;
    const visits = (since) => q("SELECT COUNT(*) n FROM transactions WHERE type='earn' AND voided_at IS NULL AND created_at >= ?", since).n;
    const issued30 = q("SELECT COALESCE(SUM(points),0) n FROM transactions WHERE points > 0 AND voided_at IS NULL AND created_at >= ?", now() - 30 * day).n;
    const redeemed30 = q("SELECT COALESCE(-SUM(points),0) n, COUNT(*) c FROM transactions WHERE type='redeem' AND voided_at IS NULL AND created_at >= ?", now() - 30 * day);
    const repeat = q(`SELECT COUNT(*) total, SUM(CASE WHEN v >= 2 THEN 1 ELSE 0 END) repeaters FROM
      (SELECT customer_id, COUNT(*) v FROM transactions WHERE type='earn' AND voided_at IS NULL AND created_at >= ? GROUP BY customer_id)`, now() - 90 * day);
    const daily = [];
    for (let i = 29; i >= 0; i--) {
      const start = t0 - i * day;
      const r = q("SELECT COUNT(*) n FROM transactions WHERE type='earn' AND voided_at IS NULL AND created_at >= ? AND created_at < ?", start, start + day);
      daily.push({ date: start, visits: r.n });
    }
    const topRewards = db.prepare(`SELECT description name, COUNT(*) n FROM transactions WHERE type='redeem' AND voided_at IS NULL
      AND created_at >= ? GROUP BY description ORDER BY n DESC LIMIT 5`).all(now() - 90 * day);
    const manual30 = q("SELECT COUNT(*) n FROM transactions WHERE method='manual' AND created_at >= ?", now() - 30 * day).n;
    const voids30 = q('SELECT COUNT(*) n FROM transactions WHERE voided_at >= ?', now() - 30 * day).n;
    const byLocation = db.prepare(`SELECT l.id, l.name,
        SUM(CASE WHEN t.type='earn' THEN 1 ELSE 0 END) washes, SUM(CASE WHEN t.type='redeem' THEN 1 ELSE 0 END) redemptions
      FROM locations l LEFT JOIN transactions t ON t.location_id = l.id AND t.voided_at IS NULL AND t.created_at >= ?
      GROUP BY l.id ORDER BY l.sort_order, l.id`).all(now() - 30 * day);
    res.json({
      members: members.n, newMembers30, outstandingPoints: members.pts,
      visitsToday: visits(t0), visits7: visits(now() - 7 * day), visits30: visits(now() - 30 * day),
      pointsIssued30: issued30, pointsRedeemed30: redeemed30.n, redemptions30: redeemed30.c,
      repeatRate90: repeat.total ? Math.round((repeat.repeaters / repeat.total) * 100) : 0,
      daily, topRewards, manual30, voids30, byLocation,
    });
  });

  admin.get('/customers', (req, res) => {
    const q = str(req.query.q, { max: 100 });
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const sort = { points: 'points_balance DESC', recent: 'created_at DESC', name: 'last_name, first_name' }[req.query.sort] || 'created_at DESC';
    const digits = q.replace(/\D/g, '');
    const where = q ? `AND (email LIKE ?1 OR (first_name || ' ' || last_name) LIKE ?1 OR (?2 != '' AND (phone LIKE ?3 OR member_number LIKE ?3)))` : '';
    const params = q ? [`%${q}%`, digits, `%${digits}%`] : [];
    const total = db.prepare(`SELECT COUNT(*) n FROM users WHERE role='customer' ${where}`).get(...params).n;
    const rows = db.prepare(`SELECT u.*, (SELECT MAX(created_at) FROM transactions WHERE customer_id = u.id AND type='earn' AND voided_at IS NULL) last_visit,
        (SELECT COUNT(*) FROM transactions WHERE customer_id = u.id AND type='earn' AND voided_at IS NULL) visits
      FROM users u WHERE role='customer' ${where} ORDER BY ${sort} LIMIT 25 OFFSET ${(page - 1) * 25}`).all(...params);
    res.json({ total, page, pageSize: 25, customers: rows.map((u) => ({ ...publicUser(u), lastVisitAt: u.last_visit, visits: u.visits })) });
  });

  admin.get('/customers/:id', (req, res) => {
    const c = loadCustomer(int(req.params.id, { min: 1 }));
    const txs = db.prepare(`${TX_SELECT} WHERE t.customer_id = ? ORDER BY t.created_at DESC LIMIT 200`).all(c.id).map(txView);
    res.json({ customer: publicUser(c), stats: customerStats(c.id), transactions: txs, stampDates: ledger.summary(c.id) });
  });

  admin.patch('/customers/:id', (req, res) => {
    const c = loadCustomer(int(req.params.id, { min: 1 }));
    const b = req.body || {};
    const firstName = str(b.firstName ?? c.first_name, { max: 60, required: true, label: 'First name' });
    const lastName = str(b.lastName ?? c.last_name, { max: 60, label: 'Last name' });
    const em = b.email != null ? email(b.email) : c.email;
    const ph = b.phone != null ? phone(b.phone, true) : c.phone;
    const active = b.active != null ? (b.active ? 1 : 0) : c.active;
    if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(em, c.id)) fail(409, 'Another account uses this email.');
    if (db.prepare("SELECT 1 FROM users WHERE phone = ? AND role='customer' AND id != ?").get(ph, c.id)) fail(409, 'Another account uses this phone.');
    db.prepare('UPDATE users SET first_name=?, last_name=?, email=?, phone=?, active=?, updated_at=? WHERE id=?')
      .run(firstName, lastName, em, ph, active, now(), c.id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(c.id);
    db.audit(req.user.id, 'customer.update', c.id, { firstName, lastName, email: em, phone: ph, active: !!active }, req.ip);
    res.json({ customer: publicUser(loadCustomer(c.id)) });
  });

  admin.post('/customers/:id/adjust', (req, res) => {
    const c0 = loadCustomer(int(req.params.id, { min: 1 }));
    const kind = req.body?.kind === 'legacy' ? 'legacy' : 'adjust';
    // A paper card transfer is entered as stamps (punches); each is worth one stamp of points.
    const stamps = kind === 'legacy' ? int(req.body?.stamps, { min: 1, max: 20, label: 'Stamps' }) : null;
    const points = kind === 'legacy' ? stamps : int(req.body?.points, { min: -1000, max: 1000, label: 'Stamps' });
    if (points === 0) fail(400, 'Enter a number of stamps other than zero.');
    const reason = str(req.body?.reason, { max: 300, required: true, label: kind === 'legacy' ? 'Card details' : 'Reason' });
    const limit = db.settingInt('max_manual_adjust');
    if (req.user.role !== 'owner' && limit > 0 && Math.abs(points) > limit) fail(403, `Managers can adjust at most ${limit} stamps at a time. Ask the owner.`);
    db.tx(() => {
      ledger.expireDue(c0.id);
      const c = db.prepare('SELECT * FROM users WHERE id = ?').get(c0.id);
      if (c.points_balance + points < 0) fail(400, `Balance cannot go below zero (current balance ${c.points_balance}).`);
      const t = now();
      const desc = kind === 'legacy' ? `Paper card transfer (${stamps} stamp${stamps === 1 ? '' : 's'})` : (points > 0 ? 'Stamps added by staff' : 'Stamps removed by staff');
      const { lastInsertRowid: txId } = db.prepare(`INSERT INTO transactions (customer_id, employee_id, type, points, description, method, note, created_at)
        VALUES (?,?,?,?,?,'manual',?,?)`).run(c.id, req.user.id, kind, points, desc, reason, t);
      if (points > 0) ledger.add(c.id, points, Number(txId), t);
      else ledger.use(c.id, -points, Number(txId), t);
      db.audit(req.user.id, 'points.adjust', c.id, { points, reason, kind, stamps }, req.ip);
    });
    wallet.sync(c0.id);
    res.json({ customer: publicUser(loadCustomer(c0.id)) });
  });

  admin.post('/customers/:id/revoke-qr', (req, res) => {
    const c = loadCustomer(int(req.params.id, { min: 1 }));
    db.prepare('UPDATE users SET qr_version = qr_version + 1, updated_at = ? WHERE id = ?').run(now(), c.id);
    db.audit(req.user.id, 'customer.revoke_qr', c.id, {}, req.ip);
    wallet.sync(c.id);
    res.json({ ok: true });
  });

  admin.post('/customers/:id/reset-password', (req, res) => {
    const c = loadCustomer(int(req.params.id, { min: 1 }));
    const temp = 'Wash-' + sec.newToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 6) + Math.floor(Math.random() * 90 + 10);
    db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(sec.hashPassword(temp), now(), c.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(c.id);
    db.audit(req.user.id, 'customer.reset_password', c.id, {}, req.ip);
    res.json({ temporaryPassword: temp });
  });

  function txFilters(qs) {
    const where = [];
    const params = [];
    if (qs.type && ['earn', 'redeem', 'adjust', 'bonus', 'legacy', 'expire'].includes(qs.type)) { where.push('t.type = ?'); params.push(qs.type); }
    if (qs.method && ['qr', 'wallet', 'manual', 'system'].includes(qs.method)) { where.push('t.method = ?'); params.push(qs.method); }
    if (qs.location) { where.push('t.location_id = ?'); params.push(parseInt(qs.location, 10) || 0); }
    if (qs.employee) { where.push('t.employee_id = ?'); params.push(parseInt(qs.employee, 10) || 0); }
    if (qs.voided === '1') where.push('t.voided_at IS NOT NULL');
    if (qs.from) { const d = Date.parse(qs.from); if (d) { where.push('t.created_at >= ?'); params.push(d); } }
    if (qs.to) { const d = Date.parse(qs.to); if (d) { where.push('t.created_at < ?'); params.push(d + 86400000); } }
    return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  admin.get('/transactions', (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const f = txFilters(req.query);
    const total = db.prepare(`SELECT COUNT(*) n FROM transactions t ${f.sql}`).get(...f.params).n;
    const rows = db.prepare(`${TX_SELECT} ${f.sql} ORDER BY t.created_at DESC LIMIT 50 OFFSET ${(page - 1) * 50}`).all(...f.params).map(txView);
    res.json({ total, page, pageSize: 50, transactions: rows });
  });

  admin.get('/transactions.csv', (req, res) => {
    const f = txFilters(req.query);
    const rows = db.prepare(`${TX_SELECT} ${f.sql} ORDER BY t.created_at DESC LIMIT 100000`).all(...f.params).map(txView);
    const esc = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['id', 'date', 'location', 'type', 'points', 'description', 'amount', 'method', 'customer', 'member_number', 'employee', 'note', 'voided', 'void_reason'];
    const lines = [header.join(',')].concat(rows.map((t) => [
      t.id, new Date(t.createdAt).toISOString(), t.locationName || '', t.type, t.points, t.description,
      t.amountCents != null ? (t.amountCents / 100).toFixed(2) : '', t.method, t.customerName, t.memberNumber,
      t.employeeName || '', t.note, t.voided ? 'yes' : '', t.voidReason || '',
    ].map(esc).join(',')));
    db.audit(req.user.id, 'transactions.export', null, { count: rows.length }, req.ip);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="glendale-rewards-transactions.csv"');
    res.send(lines.join('\n'));
  });

  admin.post('/transactions/:id/void', (req, res) => {
    const reason = str(req.body?.reason, { max: 300, required: true, label: 'Reason' });
    const out = voidTransaction(req, int(req.params.id, { min: 1 }), reason);
    wallet.sync(out.customerId);
    res.json({ ok: true });
  });

  // Employees
  admin.get('/employees', (req, res) => {
    const rows = db.prepare(`SELECT u.*,
        (SELECT COUNT(*) FROM transactions WHERE employee_id = u.id AND type='earn' AND created_at >= ?) earns30,
        (SELECT COUNT(*) FROM transactions WHERE employee_id = u.id AND type='redeem' AND created_at >= ?) redeems30,
        (SELECT COUNT(*) FROM transactions WHERE employee_id = u.id AND method='manual' AND created_at >= ?) manual30
      FROM users u WHERE role IN ('cashier','manager','owner') ORDER BY active DESC, role DESC, first_name`)
      .all(now() - 30 * 86400000, now() - 30 * 86400000, now() - 30 * 86400000);
    res.json({ employees: rows.map((u) => ({ ...publicUser(u), earns30: u.earns30, redeems30: u.redeems30, manual30: u.manual30 })) });
  });

  // '' or null = works at any location.
  function homeLocation(v) {
    if (v === '' || v == null) return null;
    const id = int(v, { min: 1, label: 'Location' });
    if (!activeLocations().some((l) => l.id === id)) fail(400, 'Choose an active location.');
    return id;
  }

  // Printable register stickers, one per location.
  admin.get('/location-codes', async (req, res) => {
    const out = [];
    for (const l of activeLocations()) {
      const svg = await QRCode.toString(sec.createLocationToken(qrSecret, l.id), { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#10284a', light: '#ffffff' } });
      out.push({ ...locationView(l), svg });
    }
    res.json({ locations: out });
  });

  admin.post('/employees', ownerOnly, (req, res) => {
    const b = req.body || {};
    const role = STAFF_ROLES.includes(b.role) ? b.role : fail(400, 'Choose a role.');
    const em = email(b.email);
    const firstName = str(b.firstName, { max: 60, required: true, label: 'First name' });
    const lastName = str(b.lastName, { max: 60, label: 'Last name' });
    const ph = phone(b.phone);
    const homeLoc = homeLocation(b.locationId);
    const p = sec.passwordProblem(b.password);
    if (p) fail(400, p);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(em)) fail(409, 'An account with this email already exists.');
    const t = now();
    const { lastInsertRowid: id } = db.prepare(`INSERT INTO users (role, email, phone, first_name, last_name, password_hash, home_location_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(role, em, ph, firstName, lastName, sec.hashPassword(b.password), homeLoc, t, t);
    db.audit(req.user.id, 'employee.create', Number(id), { role, email: em }, req.ip);
    res.status(201).json({ employee: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  });

  admin.patch('/employees/:id', ownerOnly, (req, res) => {
    const id = int(req.params.id, { min: 1 });
    const e = db.prepare("SELECT * FROM users WHERE id = ? AND role != 'customer'").get(id);
    if (!e) fail(404, 'Employee not found.');
    const b = req.body || {};
    const role = b.role != null ? (STAFF_ROLES.includes(b.role) ? b.role : fail(400, 'Invalid role.')) : e.role;
    const active = b.active != null ? (b.active ? 1 : 0) : e.active;
    if (id === req.user.id && (role !== 'owner' || !active)) fail(400, 'You cannot demote or deactivate your own account.');
    const firstName = str(b.firstName ?? e.first_name, { max: 60, required: true, label: 'First name' });
    const lastName = str(b.lastName ?? e.last_name, { max: 60, label: 'Last name' });
    const ph = b.phone !== undefined ? phone(b.phone) : e.phone;
    const homeLoc = b.locationId !== undefined ? homeLocation(b.locationId) : e.home_location_id;
    db.prepare('UPDATE users SET role=?, active=?, first_name=?, last_name=?, phone=?, home_location_id=?, updated_at=? WHERE id=?')
      .run(role, active, firstName, lastName, ph, homeLoc, now(), id);
    if (b.password) {
      const p = sec.passwordProblem(b.password);
      if (p) fail(400, p);
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(sec.hashPassword(b.password), id);
    }
    if (!active || b.password || role !== e.role) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    db.audit(req.user.id, 'employee.update', id, { role, active: !!active, passwordReset: !!b.password }, req.ip);
    res.json({ employee: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  });

  // Rewards catalog and wash packages
  function catalogRoutes(name, table, parse) {
    admin.get(`/${name}`, (req, res) => {
      res.json({ items: db.prepare(`SELECT * FROM ${table} ORDER BY active DESC, sort_order, id`).all() });
    });
    admin.post(`/${name}`, ownerOnly, (req, res) => {
      const v = parse(req.body || {});
      const cols = Object.keys(v);
      const { lastInsertRowid } = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(v));
      db.audit(req.user.id, `${name}.create`, Number(lastInsertRowid), v, req.ip);
      res.status(201).json({ item: db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(lastInsertRowid) });
    });
    admin.patch(`/${name}/:id`, ownerOnly, (req, res) => {
      const id = int(req.params.id, { min: 1 });
      const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
      if (!existing) fail(404, 'Not found.');
      const v = parse({ ...existing, ...camelToRow(existing), ...(req.body || {}) });
      db.prepare(`UPDATE ${table} SET ${Object.keys(v).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(v), id);
      db.audit(req.user.id, `${name}.update`, id, v, req.ip);
      res.json({ item: db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) });
    });
  }
  const camelToRow = (r) => ({
    pointsCost: r.points_cost, priceCents: r.price_cents, sortOrder: r.sort_order,
    active: r.active,
  });
  catalogRoutes('locations', 'locations', (b) => ({
    name: str(b.name, { max: 80, required: true, label: 'Name' }),
    address: str(b.address, { max: 200, label: 'Address' }),
    phone: str(b.phone, { max: 30, label: 'Phone' }),
    latitude: coord(b.latitude, 90, 'Latitude'),
    longitude: coord(b.longitude, 180, 'Longitude'),
    active: b.active === false || b.active === 0 ? 0 : 1,
    sort_order: int(b.sortOrder ?? 0, { min: 0, max: 1000, label: 'Sort order' }),
  }));
  catalogRoutes('rewards', 'rewards', (b) => ({
    name: str(b.name, { max: 80, required: true, label: 'Name' }),
    description: str(b.description, { max: 300, label: 'Description' }),
    kind: ['free_wash', 'discount', 'service', 'other'].includes(b.kind) ? b.kind : fail(400, 'Choose a reward type.'),
    points_cost: int(b.pointsCost, { min: 1, max: 1000, label: 'Stamps needed' }),
    active: b.active === false || b.active === 0 ? 0 : 1,
    sort_order: int(b.sortOrder ?? 0, { min: 0, max: 1000, label: 'Sort order' }),
  }));
  catalogRoutes('services', 'services', (b) => ({
    name: str(b.name, { max: 80, required: true, label: 'Name' }),
    description: str(b.description, { max: 300, label: 'Description' }),
    price_cents: int(b.priceCents, { min: 0, max: 10_000_000, label: 'Price' }),
    points: STAMPS_PER_VISIT, // every wash earns one stamp
    active: b.active === false || b.active === 0 ? 0 : 1,
    sort_order: int(b.sortOrder ?? 0, { min: 0, max: 1000, label: 'Sort order' }),
  }));

  // Settings
  const SETTING_RULES = {
    business_name: (v) => str(v, { max: 80, required: true, label: 'Business name' }),
    business_website: (v) => { const s = str(v, { max: 200, label: 'Website' }); if (s && !/^https?:\/\//.test(s)) fail(400, 'Website must start with https://'); return s; },
    program_name: (v) => str(v, { max: 80, required: true, label: 'Program name' }),
    stamp_expiry_months: (v) => String(int(v, { min: 0, max: 60, label: 'Stamp expiry (months)' })),
    signup_bonus: (v) => String(int(v, { min: 0, max: 20, label: 'Sign-up bonus' })),
    earn_cooldown_minutes: (v) => String(int(v, { min: 0, max: 1440, label: 'Cooldown' })),
    max_earns_per_day: (v) => String(int(v, { min: 0, max: 50, label: 'Max washes per day' })),
    qr_ttl_seconds: (v) => String(int(v, { min: 60, max: 3600, label: 'QR lifetime' })),
    cashier_manual_entry: (v) => (v === true || v === '1' || v === 1 ? '1' : '0'),
    max_manual_adjust: (v) => String(int(v, { min: 0, max: 1000, label: 'Manager adjustment limit' })),
  };
  // ---------- wallet card setup (owner uploads Google's key here; it's never sent back) ----------
  const walletStatus = () => ({ apple: wallet.apple, google: wallet.google, publicUrl: baseUrl || null });
  admin.get('/wallet', (req, res) => res.json(walletStatus()));
  admin.put('/wallet/google', ownerOnly, (req, res) => {
    const b = req.body || {};
    let issuerId = null; let serviceAccountJson = null;
    if (b.issuerId != null && String(b.issuerId).trim() !== '') {
      issuerId = String(b.issuerId).trim();
      if (!/^\d{10,25}$/.test(issuerId)) fail(400, 'The Issuer ID is a long number (only digits). Copy it from the Google Pay & Wallet Console.');
    }
    if (b.serviceAccountJson != null && String(b.serviceAccountJson).trim() !== '') {
      let sa;
      try { sa = JSON.parse(String(b.serviceAccountJson)); } catch { fail(400, 'That file is not a Google key file (it should be a .json file).'); }
      if (sa?.type !== 'service_account' || typeof sa.client_email !== 'string' || !/\.gserviceaccount\.com$/.test(sa.client_email) || typeof sa.private_key !== 'string') {
        fail(400, 'That is not a service account key. In Google Cloud: Service accounts → your account → Keys → Add key → JSON.');
      }
      try { crypto.createPrivateKey(sa.private_key); } catch { fail(400, 'The key inside this file is damaged. Download a new JSON key and try again.'); }
      serviceAccountJson = JSON.stringify({ type: sa.type, client_email: sa.client_email, private_key: sa.private_key, project_id: sa.project_id });
    }
    if (!issuerId && !serviceAccountJson) fail(400, 'Add the Issuer ID, the key file, or both.');
    try { wallet.setGoogle({ issuerId, serviceAccountJson }); } catch (e) { fail(400, e.message); }
    db.audit(req.user.id, 'wallet.google.update', null, { issuerId: issuerId || undefined, serviceAccount: wallet.google.serviceAccountEmail || undefined }, req.ip);
    res.json(walletStatus());
  });
  admin.post('/wallet/google/test', ownerOnly, async (req, res) => {
    try { await wallet.testGoogle(); } catch (e) {
      fail(400, /token request failed/i.test(e.message)
        ? 'Google refused this key. Make sure the key is new and the Google Wallet API is turned on in that Google Cloud project.'
        : e.message);
    }
    res.json({ ok: true, ...walletStatus() });
  });
  admin.delete('/wallet/google', ownerOnly, (req, res) => {
    wallet.clearGoogle();
    db.audit(req.user.id, 'wallet.google.remove', null, {}, req.ip);
    res.json(walletStatus());
  });
  // Apple: the server makes the private key + request file; the owner uploads Apple's pass.cer back.
  const certBody = (req) => {
    const c = String(req.body?.certificate || '').trim();
    if (!c) fail(400, 'Choose the certificate file.');
    if (c.length > 12000) fail(400, 'That file is too big to be a certificate.');
    return c;
  };
  admin.post('/wallet/apple/request', ownerOnly, (req, res) => {
    let csr; try { csr = wallet.appleRequest(); } catch (e) { fail(400, e.message); }
    db.audit(req.user.id, 'wallet.apple.request', null, {}, req.ip);
    res.json({ csr, fileName: 'ClassicRewards.certSigningRequest' });
  });
  admin.put('/wallet/apple', ownerOnly, async (req, res) => {
    const c = certBody(req);
    try { await wallet.setAppleCertificate(c); } catch (e) { fail(400, e.message); }
    db.audit(req.user.id, 'wallet.apple.update', null, { passTypeId: wallet.apple.passTypeId, teamId: wallet.apple.teamId }, req.ip);
    res.json(walletStatus());
  });
  admin.put('/wallet/apple/wwdr', ownerOnly, (req, res) => {
    const c = certBody(req);
    try { wallet.setAppleWwdr(c); } catch (e) { fail(400, e.message); }
    db.audit(req.user.id, 'wallet.apple.wwdr', null, {}, req.ip);
    res.json(walletStatus());
  });
  admin.post('/wallet/apple/test', ownerOnly, (req, res) => {
    let out; try { out = wallet.testApple(); } catch (e) { fail(400, e.message); }
    res.json({ ok: true, ...out, ...walletStatus() });
  });
  admin.delete('/wallet/apple', ownerOnly, (req, res) => {
    wallet.clearApple();
    db.audit(req.user.id, 'wallet.apple.remove', null, {}, req.ip);
    res.json(walletStatus());
  });

  admin.get('/settings', (req, res) => res.json({
    settings: db.getSettings(),
    wallet: { apple: wallet.apple, google: wallet.google, publicUrl: baseUrl || null },
  }));
  admin.put('/settings', ownerOnly, (req, res) => {
    const b = req.body || {};
    const changed = {};
    for (const [k, rule] of Object.entries(SETTING_RULES)) {
      if (b[k] !== undefined) changed[k] = rule(b[k]);
    }
    db.tx(() => {
      for (const [k, v] of Object.entries(changed)) db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(v, k);
      db.audit(req.user.id, 'settings.update', null, changed, req.ip);
    });
    res.json({ settings: db.getSettings() });
  });

  admin.get('/audit', (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const rows = db.prepare(`SELECT a.*, (u.first_name || ' ' || u.last_name) actor_name, u.role actor_role,
        (t.first_name || ' ' || t.last_name) target_name
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN users t ON t.id = a.target_id
      ORDER BY a.created_at DESC LIMIT 100 OFFSET ?`).all((page - 1) * 100);
    res.json({ page, entries: rows.map((r) => ({ id: r.id, action: r.action, actorName: r.actor_name, actorRole: r.actor_role, targetName: r.target_name, details: JSON.parse(r.details), ip: r.ip, createdAt: r.created_at })) });
  });

  api.use('/staff', staff);
  api.use('/admin', admin);
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);
  app.use('/wallet', wallet.router);

  // Stamps whose 12 months are up expire on their own, and wallet cards update.
  function sweepExpired() {
    try {
      const ids = db.tx(() => ledger.expireDue());
      ids.forEach((id) => wallet.sync(id));
    } catch (e) { log.error('Stamp expiry sweep failed:', e.message); }
  }
  sweepExpired();
  const sweepTimer = setInterval(sweepExpired, 60 * 60 * 1000);
  sweepTimer.unref();
  app.locals.ledger = ledger;
  app.locals.wallet = wallet;

  // ---------- pages ----------
  const pub = path.join(__dirname, '..', 'public');
  const page = (file) => (req, res) => res.sendFile(path.join(pub, file));
  const guardPage = (check, file) => (req, res) => {
    if (!req.user) return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
    if (!check(req.user)) return res.redirect(302, homeFor(req.user));
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(pub, file));
  };
  const homeFor = (u) => (u.role === 'customer' ? '/app' : u.role === 'cashier' ? '/staff' : '/admin');

  app.get('/', page('index.html'));
  app.get('/login', (req, res) => (req.user ? res.redirect(302, homeFor(req.user)) : res.sendFile(path.join(pub, 'login.html'))));
  app.get('/signup', (req, res) => (req.user ? res.redirect(302, homeFor(req.user)) : res.sendFile(path.join(pub, 'signup.html'))));
  app.get('/terms', page('terms.html'));
  app.get('/sign', guardPage((u) => ROLE_RANK[u.role] >= ROLE_RANK.manager, 'sign.html'));
  app.get('/register-codes', guardPage((u) => ROLE_RANK[u.role] >= ROLE_RANK.manager, 'register-codes.html'));
  app.get('/app', guardPage((u) => u.role === 'customer', 'app.html'));
  app.get('/staff', guardPage((u) => ROLE_RANK[u.role] >= ROLE_RANK.cashier, 'staff.html'));
  app.get('/admin', guardPage((u) => ROLE_RANK[u.role] >= ROLE_RANK.manager, 'admin.html'));
  app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
  app.use(express.static(pub, { index: false, extensions: [] }));

  // ---------- errors ----------
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

module.exports = { createApp };
