# Glendale Classic Car Wash: Classic Rewards

A digital, QR-code rewards and loyalty program for Glendale Classic Car Wash (725 E. Colorado St. and 5720 San Fernando Rd., Glendale). It replaces the paper punch card ("10th regular wash free", with unused stamps expiring every year) with a digital punch card on the customer's phone. Same reward, valid at both locations, and **stamps never expire**.

| Who | Where | What they do |
|---|---|---|
| Customers | `/signup`, `/app` (phone-friendly) | Create an account, show a personal QR code, see their stamps, progress, history, and redeem rewards |
| Cashiers | `/staff` (counter tablet, phone or PC) | Scan the customer's code with the camera or a handheld scanner, pick the wash package to add a stamp, confirm free washes |
| Managers | `/admin` + `/staff` | Everything cashiers do, plus look up customers by phone, adjust stamps, move paper-card stamps, void transactions, reports, CSV export |
| Owner | `/admin` | Everything, plus employees, rewards, wash packages, program settings and the audit log |

## Running it

Needs **Node.js 22.13 or newer**. There is no database server to install: data lives in one SQLite file.

```bash
cd glendale-rewards
npm install
OWNER_EMAIL=you@glendalecarwash.com OWNER_PASSWORD='ChooseAStrong1' npm start
# open http://localhost:3000
```

On first start it creates the owner account. If you leave out `OWNER_PASSWORD`, a random one is printed once in the console.

Try it with sample data (a cashier, a manager, 12 customers and 60 days of visits; password `Demo1234` for all):

```bash
npm run seed-demo   # cashier@demo.test, manager@demo.test, ana@demo.test
npm test            # 16 API tests: permissions, QR security, fraud limits, voids
```

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DATA_DIR` | `./data` | Holds `rewards.db` and the QR signing key. **Back this folder up.** |
| `QR_SECRET` | generated into `DATA_DIR/qr-secret.key` | Key that signs QR codes (32+ chars) |
| `OWNER_EMAIL` / `OWNER_PASSWORD` | | First owner account (first start only) |
| `NODE_ENV=production` | | Secure cookies (HTTPS only) |
| `TRUST_PROXY=1` | | Set when behind a proxy or load balancer (Render, Railway, Nginx…) |
| `TZ` | `America/Los_Angeles` | Used for "washes per day" limits and reports |

### Going live

1. Host it on any Node host with a persistent disk (Render, Railway, Fly.io, a small VPS), **with HTTPS**. Phone cameras only open on HTTPS pages.
2. Point a subdomain at it, e.g. `rewards.glendalecarwash.com`, and add a "Rewards" link on the main website.
3. Set `NODE_ENV=production`, `TRUST_PROXY=1`, and keep `DATA_DIR` on the persistent disk. Back it up daily.
4. Sign in as owner → **Locations**: check addresses and phones. **Wash packages**: your real wash names and prices. **Rewards**: your real rewards. **Employees**: add each cashier with their own login.
5. Print a counter sign with a QR code that links to `/signup`.

## How the rewards work

* **It works exactly like the paper card: 1 stamp per visit.** Every visit earns one stamp, whatever wash the customer buys. After 9 stamps, the 10th regular wash is free. Customers see a digital punch card with 10 boxes and the same blue "for Regular wash" band.
* The cashier still picks which wash was bought. That doesn't change the stamp (always 1); it's recorded so the owner can see what customers buy. **Wash names and prices are placeholders: enter the real menu in Admin → Wash packages.** Prices stay hidden until you enter them.
* The only default reward is Free Regular Wash (9 stamps). The owner can add others in Admin → Rewards, priced in stamps.
* New members get no free stamps by default, the same as the paper card. The owner can turn on a sign-up stamp in Settings.
* **Both locations:** one account works at either location. Each register picks its location once, every transaction records where it happened, and Admin reports by location.
* **No expiration.** Unused paper-card stamps expired every year. Here there is no expiry at all.
* **Paper cards move over by stamp count:** a manager opens the customer → **Transfer paper card**, enters how many stamps are punched (each becomes one digital stamp) and the card details, and keeps or marks the paper card so it can't be used again.
* Internally the database columns are still named `points`; 1 point = 1 stamp. A database from the earlier 10-points-per-stamp version is converted automatically on start.

## Fraud prevention

* **Only signed-in employees can add stamps or redeem free washes.** Customers have no way to change their own balance, and every staff action is checked on the server.
* **QR codes are signed, short-lived and single-use.** The code is signed with a server-side key, so it cannot be forged or edited. It expires after 5 minutes (configurable) and refreshes on its own. Once used for a transaction it cannot be used again, so screenshots and shared photos don't work. A manager can revoke all of a customer's codes instantly.
* **Limits:** a cooldown between earns (default 30 min) and a maximum of 2 stamps per customer per day (adjustable).
* **Roles:** cashiers must scan a live QR code. Phone/name lookup without a code is manager-only, unless the owner allows cashiers to use it for earning. Redeeming without a code is always manager-only. Managers' manual adjustments are capped (default 20 stamps), and only the owner manages employees, rewards and settings.
* **No self-dealing:** an employee can't earn or redeem on a rewards account with their own phone number.
* **Mistakes and voids:** cashiers can undo their own transaction within 10 minutes; anything else needs a manager and a reason. Points already spent can't be voided away.
* **Audit log:** staff sign-ins, every stamp change, void, adjustment, export and settings change, with who, when and IP. The Overview and Employees pages surface manual entries and voids per employee.
* **Security basics:** scrypt-hashed passwords, account lockout after 5 failed sign-ins, rate limits, HttpOnly session cookies, CSRF protection, a strict Content-Security-Policy, and CSV exports that are safe to open in Excel.

## Branding

Colors are taken from the Glendale Classic Car Wash card: classic red, sky blue, sunshine yellow, and the slate blue band from the punch card. They live at the top of `public/css/styles.css`. The logo at `public/img/logo.svg` (also `public/favicon.svg`) is a simple drawing in the style of the real logo (water arcs, red classic convertible, yellow swoosh). For the best result, replace it with the original logo file from the business. Locations and the program name are editable in Admin.

## Not included yet (good next steps)

* Self-service "forgot password" by email or SMS. Today, a manager resets it at the counter from the customer's page and hands over a temporary password.
* Email/SMS marketing to opted-in members (the opt-in is already collected).
* Apple Wallet / Google Wallet passes.
* POS integration, so stamps are added automatically from the sale.

## Project layout

```
server.js            entry point: config, first-run owner, start
server/db.js         SQLite schema, default packages, rewards and settings
server/security.js   passwords, sessions, signed QR tokens, rate limits, headers, CSRF
server/app.js        all API routes and page routing
public/              landing, sign-in/up, customer app, register, admin (plain HTML/CSS/JS)
scripts/seed-demo.js demo data
test/api.test.js     API tests
```
