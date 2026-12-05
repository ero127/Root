# Free hosting on Oracle Cloud ("Always Free")

This runs Classic Rewards for **$0 a month** on an Oracle Cloud Always Free server, with free HTTPS (Caddy + Let's Encrypt), automatic restarts, automatic security updates and daily backups.

The trade-off compared with Render (about $7/month): you set up the server once (about 45 minutes, mostly clicking), and you're the one who looks after it. The script below does the technical part.

---

## 1. Create the Oracle Cloud account
1. Go to **oracle.com/cloud/free** → **Start for free**. Use the business's details and email.
2. A card is needed to verify identity. Always Free resources are not charged.
3. **Home region:** pick one near Glendale, such as **US West (San Jose)** or **US West (Phoenix)**. It can't be changed later.

## 2. Create the server
1. In the Oracle console: **☰ → Compute → Instances → Create instance**.
2. **Name:** `classic-rewards`.
3. **Image:** click *Change image* → **Canonical Ubuntu 24.04**.
4. **Shape:** click *Change shape* and pick one marked **Always Free-eligible**:
   - **Ampere → VM.Standard.A1.Flex** with 1 OCPU and 6 GB memory (faster), or
   - **Specialty and previous generation → VM.Standard.E2.1.Micro** (use this if Ampere says "out of capacity").
5. **Networking:** keep the defaults (new network, **Assign a public IPv4 address**: yes).
6. **SSH keys:** choose **Generate a key pair for me** and click **Save private key**. Keep this file safe: it's the key to the server.
7. Click **Create**. When it's running, copy the **Public IP address** (for example `129.146.12.34`).

## 3. Open the web ports in Oracle's network
1. On the instance page, click the **Subnet** link → **Security Lists** → the default security list → **Add Ingress Rules**.
2. Source CIDR `0.0.0.0/0`, IP protocol **TCP**, destination port **80** → Add.
3. Do it again for port **443**.

(The setup script opens the same ports on the server itself.)

## 4. Connect to the server
On a Mac (Terminal) or Windows 10/11 (PowerShell):

```bash
# Mac only, once: protect the key file
chmod 600 ~/Downloads/ssh-key-*.key

ssh -i ~/Downloads/ssh-key-XXXX.key ubuntu@YOUR_PUBLIC_IP
```

On Windows, use the path of the key file instead, e.g. `ssh -i C:\Users\you\Downloads\ssh-key-XXXX.key ubuntu@YOUR_PUBLIC_IP`. Type `yes` the first time.

## 5. Download the code and run the setup
On the server:

```bash
git clone -b claude/glendale-rewards-program-tc9vbc https://github.com/ero127/Root.git
sudo bash Root/glendale-rewards/deploy/oracle/setup.sh
```

* If the GitHub repository is private, `git clone` asks for a username and password. Enter your GitHub username, and as the password a **token**: GitHub → Settings → Developer settings → Fine-grained tokens → Generate, with access to only this repository and **Contents: Read-only**.
* If the code has been merged to `main`, leave out `-b claude/...`.

The script asks three things:
1. **The address.** Press Enter to use a free test address like `129-146-12-34.sslip.io` that works right away. You can switch to `rewards.glendalecarwash.com` later (step 7).
2. **The owner's email.**
3. **The owner's password.**

It takes about 5 minutes and ends with **All set!** and the links.

## 6. Check it
* Open `https://<your address>` on your phone: the rewards homepage.
* Sign in at `/admin` with the owner email and password, then finish the setup (locations, wash menu, employees) as in the main README.
* Then remove the password from the server file (the script prints this command):
  `sudo sed -i '/^OWNER_PASSWORD=/d' /etc/glendale-rewards.env`

## 7. Switch to rewards.glendalecarwash.com
1. Where the glendalecarwash.com domain is managed, add a record: type **A**, name **rewards**, value **the server's public IP**.
2. Wait until it works (usually minutes, sometimes an hour), then on the server:

```bash
sudo sed -i 's#^PUBLIC_URL=.*#PUBLIC_URL=https://rewards.glendalecarwash.com#' /etc/glendale-rewards.env
sudo bash Root/glendale-rewards/deploy/oracle/setup.sh
```

Customer accounts and stamps carry over; nothing is lost.

---

## Everyday care

| Task | Command (on the server) |
|---|---|
| Is it running? | `sudo systemctl status glendale-rewards` |
| See recent logs | `sudo journalctl -u glendale-rewards -n 50` |
| Restart | `sudo systemctl restart glendale-rewards` |
| Install a new version | `cd Root && git pull && sudo bash glendale-rewards/deploy/oracle/update.sh` |
| Add wallet keys or change settings | `sudo nano /etc/glendale-rewards.env`, then restart |

**Backups:** a copy of the database is saved every night to `/var/backups/glendale-rewards` and kept for 30 days. Those copies live on the same server, so also download one now and then from your own computer:

```bash
ssh -i KEYFILE ubuntu@YOUR_PUBLIC_IP 'sudo sqlite3 /var/lib/glendale-rewards/rewards.db ".backup /tmp/r.db" && sudo cat /tmp/r.db && sudo rm /tmp/r.db' > rewards-backup.db
ssh -i KEYFILE ubuntu@YOUR_PUBLIC_IP 'sudo cat /var/lib/glendale-rewards/qr-secret.key' > qr-secret.key
```

Keep both files private: together they are the whole program (customers, stamps, and the key that signs QR codes).

## Good to know
* **Idle servers:** Oracle may reclaim Always Free servers it considers idle on free-tier accounts. Upgrading the account to **Pay As You Go** stops that, and Always Free resources stay free. If you upgrade, set a **budget alert** (Billing → Budgets) of $1 so you'd be told if anything ever costs money.
* Oracle's free-tier rules can change; check oracle.com/cloud/free for the current terms.
* Security updates install automatically. Reboot the server once in a while (`sudo reboot`); the rewards site starts again on its own.
