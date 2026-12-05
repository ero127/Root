'use strict';
(function () {
  const { api, html, raw, toast, modal, fmt, TX_LABEL, REWARD_ICON, punchCard, applyPartials } = window.GCW;
  const $ = (id) => document.getElementById(id);
  let data = null;
  let historyPage = 1;

  // ---------- tabs ----------
  function go(tab) {
    document.querySelectorAll('[data-tab]').forEach((s) => s.classList.toggle('hidden', s.dataset.tab !== tab));
    document.querySelectorAll('.tabbar [data-goto]').forEach((b) => b.classList.toggle('active', b.dataset.goto === tab));
    if (tab === 'history') loadHistory(true);
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]'); if (g) { go(g.dataset.goto); return; }
    const q = e.target.closest('[data-show-qr]'); if (q) { openQr(null); return; }
    const r = e.target.closest('[data-redeem]'); if (r) openQr(Number(r.dataset.redeem));
  });

  const txRow = (t) => html`<div class="history-item">
    <div class="icon">${t.type === 'earn' ? '🚿' : t.type === 'redeem' ? '🎁' : t.type === 'expire' ? '⏳' : '⭐'}</div>
    <div class="info"><b>${t.description || TX_LABEL[t.type]}</b><span class="small muted">${fmt.dateTime(t.createdAt)}${t.voided ? ' · reversed' : ''}</span></div>
    <div class="${raw(t.points >= 0 ? 'pts-pos' : 'pts-neg')} ${raw(t.voided ? 'muted' : '')}">${fmt.pts(t.points)}</div></div>`;

  const rewardRow = (r) => html`<div class="reward-item ${raw(r.available ? '' : 'locked')}">
    <div class="icon">${REWARD_ICON[r.kind] || '🎁'}</div>
    <div class="info"><b>${r.name}</b><span class="small muted">${fmt.stamps(r.pointsCost)}${r.available ? '' : ` · ${fmt.num(r.pointsNeeded)} more to go`}</span></div>
    ${r.available ? html`<button class="btn btn-primary btn-sm" data-redeem="${r.id}">Redeem</button>` : html`<span class="badge">Locked</span>`}</div>`;

  async function load() {
    data = await api('/me/dashboard');
    const u = data.user;
    $('hello').textContent = 'Hi, ' + u.firstName;
    $('balance').textContent = fmt.num(u.points);
    $('memberNo').textContent = 'Member ' + fmt.member(u.memberNumber);
    $('visits').textContent = fmt.num(data.stats.totalVisits);
    $('lifetime').textContent = fmt.num(u.lifetimePoints);
    $('redeemed').textContent = fmt.num(data.stats.rewardsRedeemed);
    const n = data.nextReward;
    if (n) {
      setTimeout(() => { $('progressBar').style.width = Math.round(n.progress * 100) + '%'; }, 50);
      $('nextText').textContent = `${fmt.stamps(n.pointsNeeded)} to go until your ${n.name}`;
    } else {
      $('progressBar').style.width = '100%';
      $('nextText').textContent = 'You can redeem every reward! 🎉';
    }
    const sc = data.stampCard;
    $('punchWrap').classList.toggle('hidden', !sc);
    if (sc) {
      $('punch').innerHTML = String(punchCard(sc, data.stampDates?.stamps || []));
      applyPartials($('punch'));
      $('stampCount').textContent = sc.freeReady ? 'Card complete!' : `${sc.filled} of ${sc.boxes - 1} stamps`;
      const btn = $('freeReadyBtn');
      btn.classList.toggle('hidden', !sc.freeReady);
      btn.textContent = sc.freeReady > 1 ? `🎉 ${sc.freeReady} free washes ready · Redeem one` : `🎉 Your ${sc.rewardName} is ready · Redeem`;
      btn.dataset.redeem = sc.rewardId;
    }
    const ne = data.stampDates?.nextExpiry;
    const soon = ne && ne.at - Date.now() < 60 * 24 * 60 * 60 * 1000;
    $('expiryLine').classList.toggle('hidden', !ne);
    if (ne) $('expiryLine').textContent = `${soon ? '⏳ ' : ''}${fmt.stamps(ne.count)} ${ne.count === 1 ? 'expires' : 'expire'} on ${fmt.date(ne.at)}${soon ? '. Come in before then!' : ''}`;
    const months = data.program.stampExpiryMonths;
    $('expiryRule').textContent = months
      ? `Each stamp is good for ${months} months from the day you earn it. No more losing the whole card at the end of the year: only a stamp you haven't used in ${months} months goes away. When you use a free wash, your oldest stamps are used first.`
      : 'Your stamps never expire. They stay yours until you use them.';
    const w = data.wallet || {};
    const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
    const isAndroid = /Android/.test(navigator.userAgent);
    // Show the wallet that fits the phone; on a computer show whichever is set up.
    const showApple = w.apple && !isAndroid;
    const showGoogle = w.google && !(isApple && w.apple);
    $('appleWalletBtn').classList.toggle('hidden', !showApple);
    $('googleWalletBtn').classList.toggle('hidden', !showGoogle);
    $('walletCard').classList.toggle('hidden', !showApple && !showGoogle);
    $('locList').innerHTML = String(html`${(data.locations || []).map((l) => html`<div class="reward-item"><div class="icon">📍</div><div class="info"><b>${l.name}</b><span class="small muted">${l.address}</span></div>${l.phone ? html`<a class="btn btn-ghost btn-sm" href="tel:${l.phone.replace(/[^0-9+]/g, '')}">Call</a>` : ''}</div>`)}`);
    const ready = data.rewards.filter((r) => r.available);
    $('readyCard').classList.toggle('hidden', !ready.length);
    $('readyList').innerHTML = String(html`${ready.map(rewardRow)}`);
    $('recentList').innerHTML = data.recent.length ? String(html`${data.recent.slice(0, 5).map(txRow)}`) : '<p class="muted">No visits yet. Show your QR code on your next wash!</p>';
    $('rewardsList').innerHTML = String(html`${data.rewards.map(rewardRow)}`);
    $('earnList').innerHTML = String(html`${data.services.map((s) => html`<div class="reward-item"><div class="icon">🚿</div><div class="info"><b>${s.name}</b><span class="small muted">${s.priceCents ? fmt.money(s.priceCents) : ''}</span></div><span class="pts-pos">1 stamp</span></div>`)}`);
    $('pf_first').value = u.firstName; $('pf_last').value = u.lastName; $('pf_email').value = u.email;
    $('pf_phone').value = fmt.phone(u.phone); $('pf_marketing').checked = u.marketingOptIn;
    $('memberSince').textContent = fmt.date(u.createdAt) + ' · Member ' + fmt.member(u.memberNumber);
  }

  // ---------- home screen (no app store, no download) ----------
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let installEvent = null;
  function showHomeCard() {
    if (standalone || localStorage.getItem('gcw_home_dismissed')) return;
    const android = /Android/.test(navigator.userAgent);
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    if (!android && !ios && !installEvent) return;
    $('homeCard').classList.remove('hidden');
    $('iosHow').classList.toggle('hidden', !ios);
    $('androidHow').classList.toggle('hidden', !android || !!installEvent);
    $('installBtn').classList.toggle('hidden', !installEvent);
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; showHomeCard(); });
  $('installBtn').onclick = async () => {
    if (!installEvent) return;
    installEvent.prompt();
    await installEvent.userChoice.catch(() => null);
    installEvent = null;
    $('homeCard').classList.add('hidden');
  };
  $('homeDismiss').onclick = () => { localStorage.setItem('gcw_home_dismissed', '1'); $('homeCard').classList.add('hidden'); };
  showHomeCard();

  async function loadHistory(reset) {
    if (reset) { historyPage = 1; $('historyList').innerHTML = ''; }
    const { transactions } = await api('/me/transactions?page=' + historyPage);
    if (reset && !transactions.length) $('historyList').innerHTML = '<p class="muted">No activity yet.</p>';
    $('historyList').insertAdjacentHTML('beforeend', String(html`${transactions.map(txRow)}`));
    $('moreHistory').classList.toggle('hidden', transactions.length < 50);
  }
  $('moreHistory').onclick = () => { historyPage++; loadHistory(false); };

  // ---------- QR screen ----------
  let qrTimer = null; let refreshTimer = null; let currentReward = null; let wakeLock = null;
  async function fetchQr() {
    try {
      const q = await api('/me/qr' + (currentReward ? '?reward=' + currentReward : ''));
      $('qrBox').innerHTML = q.svg; // server-generated SVG
      $('qrMember').textContent = fmt.member(q.memberNumber);
      const rb = $('qrReward');
      if (q.reward) { rb.textContent = '🎁 Redeeming: ' + q.reward.name + ' (' + fmt.stamps(q.reward.pointsCost) + ')'; rb.classList.remove('hidden'); }
      else rb.classList.add('hidden');
      clearInterval(qrTimer);
      const tick = () => {
        const s = Math.max(0, Math.round((q.expiresAt - Date.now()) / 1000));
        $('qrTimer').textContent = s > 0 ? `Code refreshes automatically · valid ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Refreshing…';
      };
      tick(); qrTimer = setInterval(tick, 1000);
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(fetchQr, q.refreshInSeconds * 1000);
    } catch (e) {
      $('qrBox').innerHTML = ''; $('qrBox').textContent = e.message;
      refreshTimer = setTimeout(fetchQr, 15000);
    }
  }
  async function openQr(rewardId) {
    currentReward = rewardId;
    $('qrName').textContent = data ? data.user.name : '';
    $('qrBox').innerHTML = '<span class="muted">Loading…</span>';
    $('qrScreen').classList.remove('hidden');
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
    fetchQr();
  }
  function closeQr() {
    $('qrScreen').classList.add('hidden');
    clearInterval(qrTimer); clearTimeout(refreshTimer);
    try { wakeLock?.release(); } catch { /* ignore */ }
    load().catch(() => {}); // pick up points the cashier just added
  }
  $('qrClose').onclick = closeQr;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('qrScreen').classList.contains('hidden')) closeQr(); });
  // While the code is on screen, poll for the scan result so the customer sees the new balance.
  setInterval(async () => {
    if ($('qrScreen').classList.contains('hidden') || !data) return;
    try {
      const before = data.user.points;
      const fresh = await api('/me/dashboard');
      if (fresh.user.points !== before) {
        const diff = fresh.user.points - before;
        data = fresh;
        closeQr();
        toast(diff > 0 ? `Stamped! You now have ${fmt.stamps(fresh.user.points)}.` : `Free wash redeemed! You have ${fmt.stamps(fresh.user.points)} left.`, 'ok');
      }
    } catch { /* ignore */ }
  }, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('qrScreen').classList.contains('hidden')) fetchQr(); });

  // ---------- account ----------
  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = e.target.querySelector('.form-error'); errBox.classList.add('hidden');
    try {
      await api('/me', { method: 'PATCH', body: { firstName: $('pf_first').value, lastName: $('pf_last').value, phone: $('pf_phone').value, marketingOptIn: $('pf_marketing').checked } });
      toast('Saved', 'ok'); load();
    } catch (ex) { errBox.textContent = ex.message; errBox.classList.remove('hidden'); }
  });
  $('changePw').onclick = () => modal({
    title: 'Change password', submitLabel: 'Update password',
    fields: [
      { name: 'currentPassword', label: 'Current password', type: 'password', attrs: 'autocomplete="current-password"' },
      { name: 'newPassword', label: 'New password', type: 'password', hint: 'At least 8 characters, with a letter and a number.', attrs: 'autocomplete="new-password"' },
    ],
    onSubmit: (v) => api('/me/password', { method: 'POST', body: v }).then(() => toast('Password updated', 'ok')),
  });

  if (new URLSearchParams(location.search).get('welcome')) {
    $('welcome').classList.remove('hidden'); history.replaceState(null, '', '/app');
  }
  load().catch((e) => toast(e.message, 'error'));
})();
