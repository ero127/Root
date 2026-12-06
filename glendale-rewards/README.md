# Glendale Classic Car Wash: Classic Rewards

A digital, QR-code rewards and loyalty program for Glendale Classic Car Wash (725 E. Colorado St. and 5720 San Fernando Rd., Glendale). It replaces the paper punch card ("10th regular wash free", with unused stamps expiring every year) with a digital punch card on the customer's phone. Same reward, valid at both locations, and instead of the whole card resetting every year, **each stamp is good for 12 months from the day it was earned**. Customers don't download anything: it's a website, and they can add their punch card to Apple Wallet or Google Wallet, or to their home screen.

| Who | Where | What they do |
|---|---|---|
| Customers | `/signup`, `/app` (phone-friendly, no download) | Create an account, show a personal QR code, see their stamps, progress, history, and redeem rewards |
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
npm test            # 26 tests: permissions, QR security, fraud limits, voids, stamp expiry, wallet cards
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
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL` on Render | The site's https address, e.g. `https://rewards.glendalecarwash.com`. Needed for wallet cards |
| `APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID`, `APPLE_PASS_CERT`, `APPLE_PASS_KEY`, `APPLE_PASS_KEY_PASSWORD`, `APPLE_WWDR_CERT` | | Apple Wallet (optional, see below) |
| `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT` | | Google Wallet (optional, see below) |

### Going live (Render, about 20 minutes)

The repository includes `render.yaml`, so Render sets everything up from it.

1. Create an account at render.com and choose **New → Blueprint**. Connect this GitHub repository. Render reads `render.yaml` and creates the web service with a 1 GB persistent disk at `/var/data` (a paid Starter plan: the free plan has no persistent disk and would lose data; check render.com/pricing for current prices).
2. When asked, enter `OWNER_EMAIL` and `OWNER_PASSWORD` (8+ characters, a letter and a number). That becomes the owner login.
3. Wait for the deploy, then open the `…onrender.com` address it gives you. It already has HTTPS, which phone cameras need.
4. Custom address (recommended): in Render → Settings → Custom Domains add `rewards.glendalecarwash.com`, then add the CNAME record Render shows at whoever manages the glendalecarwash.com domain. Set `PUBLIC_URL=https://rewards.glendalecarwash.com`. Add a "Rewards" link on the main website.
5. Sign in as owner → **Locations**: check addresses and phones. **Wash packages**: the real wash names (and prices if you want them shown). **Employees**: give each cashier their own login (never share logins; the audit log records who did what).
6. At each register (tablet, phone or PC), open `/staff`, sign in and allow the camera. Print the register location codes (Admin → Locations), stick each one by its register and scan it once: the register then always knows where it is. A USB handheld QR scanner also works: it types into the code box.
7. Print the counter sign: Admin → **Print counter sign** (`/sign`). It has a QR code that opens the sign-up page.
8. Backups: Render snapshots the disk daily. For an extra copy, download `rewards.db` from the Render shell now and then.

**Free alternative:** run it on an Oracle Cloud Always Free server for $0/month. Step-by-step guide and setup script: [`deploy/oracle/README.md`](deploy/oracle/README.md).

Any other Node host with a persistent disk and HTTPS works the same way (`npm ci`, `npm start`, `NODE_ENV=production`, `TRUST_PROXY=1`, `DATA_DIR` on the disk).

### Phone wallet cards (optional)

The wallet buttons only appear on the rewards page once the keys below are set. Admin → Settings shows what is missing. Customers still download nothing: the card opens straight in Apple Wallet / Google Wallet, and it updates itself when stamps are added, used or expire.

The wallet card shows a fixed QR code. A cashier can scan it to **add a stamp** (cooldown and daily limits still apply), but a **free wash needs the live, single-use code** from the rewards page (the back of the card links there). Managers can still redeem from a wallet card. Revoking a customer's QR codes also replaces their wallet card.

**Apple Wallet** (needs an Apple Developer account in the business's name, $99/year). Easiest: Admin → **📲 Wallet cards**, which has the steps. The owner registers a Pass Type ID at Apple, clicks **Download request file** (the server makes the private key, which never leaves it), uploads that file to Apple, and uploads the `pass.cer` Apple gives back. The Pass Type ID and Team ID are read from the certificate, and Apple's WWDR G4 certificate is downloaded automatically (or uploaded there if apple.com can't be reached). No Mac or command line needed. The certificate lasts about a year: renew by repeating those steps.

Or set it with environment variables (these win over the Admin setup):
1. developer.apple.com → Certificates, IDs & Profiles → Identifiers → **Pass Type IDs** → add one, e.g. `pass.com.glendalecarwash.rewards`.
2. Create a certificate for it (upload a CSR made in Keychain Access or with `openssl req -new -newkey rsa:2048 -nodes -keyout pass.key -out pass.csr -subj "/CN=Classic Rewards"`), download `pass.cer`, and convert it: `openssl x509 -inform der -in pass.cer -out pass.pem`.
3. Download Apple's **WWDR G4** intermediate certificate and convert it the same way to `wwdr.pem`.
4. Set `APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID` (10 characters, top right of the developer site), `APPLE_PASS_CERT` (contents of pass.pem), `APPLE_PASS_KEY` (contents of pass.key), `APPLE_WWDR_CERT` (contents of wwdr.pem), and `PUBLIC_URL`. Values may be the PEM text, base64 of it, or a file path.

**Google Wallet** (free). Easiest: Admin → **📲 Wallet cards**, where the owner pastes the Issuer ID, uploads the key file and clicks **Test connection** (no environment variables needed; the key is stored on the server and never shown again). Or set it with environment variables:
1. pay.google.com/business/console → create a Google Wallet issuer account; note the **Issuer ID**.
2. In Google Cloud, enable the **Google Wallet API**, create a service account, and download its JSON key. In the Wallet console → Users, invite the service account's email as a Developer.
3. Set `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT` (the JSON, base64 of it, or a file path) and `PUBLIC_URL` (must be https).
4. Until Google approves the issuer for publishing, only accounts added as test users in the console can save the card. Request publishing access in the console.

**"Nearby" alerts (Apple Wallet):** when a car wash has a GPS position (Admin → Locations → **📍 I'm here**, tapped while standing there, or numbers copied from Google Maps), the Apple Wallet card includes it. iPhones can then show the card on the lock screen near the car wash with the customer's own count, e.g. "Only 3 more stamps to your free wash!" or "Your free wash is ready!". iOS decides when to show it, and it only applies to customers who added the card to Apple Wallet. A website alone can't notify people by location (only an installed app or a wallet card can), and Google Wallet doesn't offer a dependable equivalent, so this is iPhone-only.

### Home screen (no app store)

The site is installable: on iPhone, Safari → Share → Add to Home Screen; on Android, Chrome offers "Add to Home screen". The rewards page shows these steps to customers.

## How the rewards work

* **It works exactly like the paper card: 1 stamp per visit.** Every visit earns one stamp, whatever wash the customer buys. After 9 stamps, the 10th regular wash is free. Customers see a digital punch card with 10 boxes and the same blue "for Regular wash" band.
* The cashier still picks which wash was bought. That doesn't change the stamp (always 1); it's recorded so the owner can see what customers buy. **Wash names and prices are placeholders: enter the real menu in Admin → Wash packages.** Prices stay hidden until you enter them.
* The only default reward is Free Regular Wash (9 stamps). The owner can add others in Admin → Rewards, priced in stamps.
* New members get no free stamps by default, the same as the paper card. The owner can turn on a sign-up stamp in Settings.
* **Both locations:** one account works at either location, every transaction records where it happened, and Admin reports by location. Nobody has to pick the location at the register: it comes from the employee's **Works at** setting (Admin → Employees), or from the signed **location code** stuck at each register (Admin → Locations → Print register location codes), scanned once. A register set by its sticker keeps that location whoever signs in.
* **Each stamp lasts 12 months.** The paper card reset every year. Now every stamp is dated (the punch card boxes show the date, like the dated paper boxes) and expires only if unused 12 months after it was earned; the others are untouched. A free wash uses the oldest stamps first. Customers see "N stamps expire on DATE" on their rewards page (highlighted in the last 60 days) and on the wallet card; staff see it when they scan. Expiry runs hourly and shows in the history as "Expired". The owner can change the months (or 0 = never) in Settings; a change applies to stamps earned from then on. Paper-card stamps moved over count from the day they are moved.
* **Paper cards move over by stamp count:** a manager opens the customer → **Transfer paper card**, enters how many stamps are punched (each becomes one digital stamp) and the card details, and keeps or marks the paper card so it can't be used again.
* Internally the database columns are still named `points`; 1 point = 1 stamp. A database from the earlier 10-points-per-stamp version is converted automatically on start.

## Fraud prevention

* **Only signed-in employees can add stamps or redeem free washes.** Customers have no way to change their own balance, and every staff action is checked on the server.
* **QR codes are signed, short-lived and single-use.** The code is signed with a server-side key, so it cannot be forged or edited. It expires after 5 minutes (configurable) and refreshes on its own. Once used for a transaction it cannot be used again, so screenshots and shared photos don't work. A manager can revoke all of a customer's codes instantly.
* **Limits:** a cooldown between earns (default 30 min) and a maximum of 2 stamps per customer per day (adjustable).
* **Roles:** cashiers must scan a live QR code. Phone/name lookup without a code is manager-only, unless the owner allows cashiers to use it for earning. Redeeming without a code is always manager-only. Managers' manual adjustments are capped (default 20 stamps), and only the owner manages employees, rewards and settings.
* **No self-dealing:** an employee can't earn or redeem on a rewards account with their own phone number.
* **Mistakes and voids:** cashiers can undo their own transaction within 10 minutes; anything else needs a manager and a reason. Stamps already used or expired can't be voided away.
* **Audit log:** staff sign-ins, every stamp change, void, adjustment, export and settings change, with who, when and IP. The Overview and Employees pages surface manual entries and voids per employee.
* **Security basics:** scrypt-hashed passwords, account lockout after 5 failed sign-ins, rate limits, HttpOnly session cookies, CSRF protection, a strict Content-Security-Policy, and CSV exports that are safe to open in Excel.

## Branding

Colors are taken from the Glendale Classic Car Wash card: classic red, sky blue, sunshine yellow, and the slate blue band from the punch card. They live at the top of `public/css/styles.css`. The logo at `public/img/logo.svg` (also `public/favicon.svg`) is a simple drawing in the style of the real logo (water arcs, red classic convertible, yellow swoosh). For the best result, replace it with the original logo file from the business. Locations and the program name are editable in Admin.

## Not included yet (good next steps)

* Self-service "forgot password" by email or SMS. Today, a manager resets it at the counter from the customer's page and hands over a temporary password.
* Email/SMS marketing to opted-in members (the opt-in is already collected).
* Reminder emails/texts before stamps expire.
* POS integration, so stamps are added automatically from the sale.

## Project layout

```
server.js            entry point: config, first-run owner, start
server/db.js         SQLite schema, default packages, rewards and settings
server/security.js   passwords, sessions, signed QR tokens, rate limits, headers, CSRF
server/app.js        all API routes and page routing
server/stamps.js     stamp ledger: dated stamps, oldest-first use, 12-month expiry, voids
server/wallet.js     Apple Wallet pass (+ update service) and Google Wallet card
public/              landing, sign-in/up, customer app, register, admin (plain HTML/CSS/JS)
scripts/seed-demo.js demo data
test/                API, stamp ledger and wallet tests
render.yaml (repo root)  one-click Render deploy
```
