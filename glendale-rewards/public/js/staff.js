'use strict';
(function () {
  const { api, html, raw, toast, modal, fmt, REWARD_ICON } = window.GCW;
  const $ = (id) => document.getElementById(id);
  let ctx = null;
  let current = null; // { code?, customerId?, view }
  let busy = false;

  // ---------- camera scanning ----------
  const video = $('video');
  const canvas = $('canvas');
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null; let scanning = false; let lastCode = ''; let lastCodeAt = 0;
  const detector = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) { $('camMsg').textContent = 'Camera is not available in this browser. Use a handheld scanner or the box below. (Camera access needs HTTPS.)'; return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      video.srcObject = stream; await video.play();
      video.classList.remove('hidden'); $('frame').classList.remove('hidden'); $('camMsg').classList.add('hidden');
      $('camToggle').textContent = 'Stop camera';
      scanning = true; requestAnimationFrame(scanLoop);
    } catch (e) {
      $('camMsg').textContent = 'Could not open the camera: ' + (e.message || e.name) + '. Allow camera access, or use the box below.';
    }
  }
  function stopCamera() {
    scanning = false;
    stream?.getTracks().forEach((t) => t.stop()); stream = null;
    video.classList.add('hidden'); $('frame').classList.add('hidden'); $('camMsg').classList.remove('hidden');
    $('camToggle').textContent = 'Start camera';
  }
  $('camToggle').onclick = () => (stream ? stopCamera() : startCamera());

  let lastFrame = 0;
  async function scanLoop(ts) {
    if (!scanning) return;
    if (ts - lastFrame > 180 && video.readyState >= 2 && !busy) {
      lastFrame = ts;
      let text = null;
      try {
        if (detector) {
          const codes = await detector.detect(video);
          text = codes[0]?.rawValue || null;
        } else {
          const w = video.videoWidth; const h = video.videoHeight;
          const scale = Math.min(1, 640 / Math.max(w, h));
          canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
          c2d.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = c2d.getImageData(0, 0, canvas.width, canvas.height);
          text = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || null;
        }
      } catch { /* keep scanning */ }
      if (text && !(text === lastCode && Date.now() - lastCodeAt < 4000)) {
        lastCode = text; lastCodeAt = Date.now();
        $('scanner').classList.add('flash'); setTimeout(() => $('scanner').classList.remove('flash'), 400);
        if (navigator.vibrate) navigator.vibrate(60);
        lookupCode(text);
      }
    }
    requestAnimationFrame(scanLoop);
  }

  $('codeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('codeInput').value.trim();
    if (v) lookupCode(v);
    $('codeInput').value = '';
  });

  // ---------- lookup & actions ----------
  async function lookupCode(code) {
    if (busy) return; busy = true;
    try {
      if (/^GCWLOC\./.test(code.trim())) { // the register's location sticker, not a customer
        const { location } = await api('/staff/location-code', { method: 'POST', body: { code } });
        setLocation(location.id, 'sticker');
        renderLocations();
        toast(`📍 This register is now set to ${location.name}`, 'ok');
        return;
      }
      const view = await api('/staff/scan', { method: 'POST', body: { code } });
      current = { code, view };
      render();
    } catch (e) { toast(e.message, 'error'); }
    finally { busy = false; }
  }
  async function lookupManual(id) {
    try {
      const view = await api('/staff/lookup/' + id, { method: 'POST', body: {} });
      current = { customerId: id, view };
      render();
      $('searchResults').innerHTML = ''; $('searchInput').value = '';
    } catch (e) { toast(e.message, 'error'); }
  }
  const target = () => ({ ...(current.code ? { code: current.code } : { customerId: current.customerId }), locationId: locationId() || undefined });

  // ---------- location (remembered on this device) ----------
  // Where the location came from: 'sticker' (scanned the register's location code), 'manual'
  // (picked in the list) or 'employee' (the signed-in employee's "works at" location).
  const LOC_KEY = 'gcw_location';
  const SRC_KEY = 'gcw_location_src';
  const locationId = () => Number(localStorage.getItem(LOC_KEY)) || null;
  const setLocation = (id, src) => { localStorage.setItem(LOC_KEY, id); localStorage.setItem(SRC_KEY, src); };
  const LOC_HINT = { sticker: 'Set by this register\'s location code.', employee: 'Set from your employee profile.', manual: 'Saved on this device.', only: 'Only one location.' };
  function renderLocations() {
    const locs = ctx.locations;
    if (!locs.some((l) => l.id === locationId())) { localStorage.removeItem(LOC_KEY); localStorage.removeItem(SRC_KEY); }
    const src = localStorage.getItem(SRC_KEY);
    const home = ctx.user.homeLocationId;
    if (locs.length === 1) setLocation(locs[0].id, 'only');
    // The employee's own location wins unless this device was set by its location sticker or by hand.
    else if (home && locs.some((l) => l.id === home) && src !== 'sticker' && src !== 'manual') setLocation(home, 'employee');
    const sel = $('locSelect');
    sel.innerHTML = String(html`${locationId() ? '' : html`<option value="">Choose location…</option>`}${locs.map((l) => html`<option value="${l.id}">${l.name} · ${l.address}</option>`)}`);
    if (locationId()) sel.value = String(locationId());
    $('locBar').classList.toggle('set', !!locationId());
    $('locHint').textContent = locationId() ? (LOC_HINT[localStorage.getItem(SRC_KEY)] || LOC_HINT.manual) : 'Scan the location code at this register, or choose it here.';
  }
  $('locSelect').onchange = () => { if ($('locSelect').value) setLocation($('locSelect').value, 'manual'); renderLocations(); };

  // After a stamp or free wash the screen goes back to "Ready to scan" by itself,
  // and the next customer's scan always replaces whatever is showing.
  let clearTimer = null;
  const CLEAR_AFTER_MS = 8000;
  function render(success) {
    clearTimeout(clearTimer);
    if (!current) { $('panel').classList.add('hidden'); $('idle').classList.remove('hidden'); return; }
    $('idle').classList.add('hidden'); $('panel').classList.remove('hidden');
    const v = current.view; const c = v.customer;
    const live = !!(current.code || current.customerId);
    const canRedeemManual = ctx.user.role !== 'cashier';
    const methodBadge = current.code ? html`<span class="badge ok">QR verified</span>` : current.customerId ? html`<span class="badge warn">Manual lookup</span>` : '';
    $('panel').innerHTML = String(html`
      ${success ? html`<div class="success-burst"><div class="tick">✓</div><h2>${success}</h2><p class="muted">Ready for the next customer: just scan their code.${!current.customerId ? ' This screen clears by itself.' : ''}</p></div>` : ''}
      <div class="head">
        <div><h2>${c.name}</h2><div class="small muted">Member ${fmt.member(c.memberNumber)} · since ${fmt.date(c.memberSince)}</div>
          <div class="small muted">${fmt.num(c.totalVisits)} washes · last visit ${fmt.ago(c.lastVisitAt)}</div><div class="row">${methodBadge}</div></div>
        <div class="center"><div class="balance">${fmt.num(c.points)}</div><div class="small muted">stamp${c.points === 1 ? '' : 's'}</div>${c.nextExpiry ? html`<div class="small muted">${fmt.num(c.nextExpiry.count)} expire${c.nextExpiry.count === 1 ? 's' : ''} ${fmt.date(c.nextExpiry.at)}</div>` : ''}</div>
      </div>
      ${live ? html`
        ${v.requestedReward ? html`<div class="alert info">🎁 Customer chose <b>${v.requestedReward.name}</b> (${fmt.stamps(v.requestedReward.pointsCost)}). Confirm below.</div>` : ''}
        <h3>Stamp today's visit: pick the wash (always 1 stamp)</h3>
        ${v.earnBlockedReason ? html`<div class="alert warn">⚠ ${v.earnBlockedReason}</div>` : ''}
        <div class="svc-grid">${v.services.map((s) => html`<button class="svc-btn" data-earn="${s.id}" ${raw(v.earnBlockedReason ? 'disabled' : '')}>
          <b>${s.name}</b><span class="small muted">${s.priceCents ? fmt.money(s.priceCents) : ''}</span><div class="pts">+1 stamp</div></button>`)}</div>
        <h3>Redeem a reward</h3>
        ${current.customerId && !canRedeemManual ? html`<div class="alert warn">Redeeming without the customer's QR code needs a manager.</div>` : ''}
        <div class="svc-grid">${v.rewards.map((r) => html`<button class="svc-btn reward ${raw(v.requestedReward?.id === r.id ? 'requested' : '')}" data-redeem="${r.id}" ${raw(r.available && (current.code || canRedeemManual) ? '' : 'disabled')}>
          <b>${REWARD_ICON[r.kind] || ''} ${r.name}</b><div class="${raw(r.available ? 'pts' : 'small muted')}">${r.available ? `uses ${fmt.stamps(r.pointsCost)}` : `needs ${fmt.stamps(r.pointsNeeded)} more`}</div></button>`)}</div>
      ` : ''}
      <div class="row" ><button class="btn btn-ghost" id="done">Done · next customer</button></div>`);
    $('done').onclick = () => { current = null; render(); $('codeInput').focus(); };
    if (success && !current.customerId) clearTimer = setTimeout(() => { current = null; render(); }, CLEAR_AFTER_MS);
    // Keep the handheld-scanner box ready so the next scan works without clicking anything.
    if (success) $('codeInput').focus({ preventScroll: true });
  }

  $('panel').addEventListener('click', async (e) => {
    const earnBtn = e.target.closest('[data-earn]');
    const redeemBtn = e.target.closest('[data-redeem]');
    if (!earnBtn && !redeemBtn) return;
    if (busy) return;
    if (!locationId()) { toast('Choose this register\'s location first (top of the page).', 'error'); $('locSelect').focus(); return; }
    if (redeemBtn) {
      const r = current.view.rewards.find((x) => x.id === Number(redeemBtn.dataset.redeem));
      const ok = await modal({ title: 'Redeem reward?', body: `Use ${fmt.stamps(r.pointsCost)} from ${current.view.customer.name}'s card for "${r.name}"?`, submitLabel: 'Redeem' });
      if (!ok) return;
    }
    busy = true;
    try {
      const out = earnBtn
        ? await api('/staff/earn', { method: 'POST', body: { ...target(), serviceId: Number(earnBtn.dataset.earn) } })
        : await api('/staff/redeem', { method: 'POST', body: { ...target(), rewardId: Number(redeemBtn.dataset.redeem) } });
      const msg = earnBtn ? `+1 stamp · ${out.service}` : `Redeemed ${out.reward}`;
      // A QR code is single-use, so after a QR transaction the actions close until the next scan.
      // A manager's manual lookup stays open.
      current = current.customerId ? { customerId: current.customerId, view: out } : { view: out };
      render(msg);
      toast(msg, 'ok');
      loadRecent();
    } catch (ex) { toast(ex.message, 'error'); }
    finally { busy = false; }
  });

  // ---------- manual search ----------
  let searchT = null;
  $('searchInput').addEventListener('input', () => {
    clearTimeout(searchT);
    const q = $('searchInput').value.trim();
    if (q.length < 3) { $('searchResults').innerHTML = ''; return; }
    searchT = setTimeout(async () => {
      try {
        const { results } = await api('/staff/search?q=' + encodeURIComponent(q));
        $('searchResults').innerHTML = results.length ? String(html`<div class="table-wrap"><table><tbody>${results.map((r) => html`
          <tr class="clickable" data-pick="${r.id}"><td><b>${r.name}</b><div class="small muted">${fmt.member(r.memberNumber)}${r.phoneLast4 ? ' · ••• ' + r.phoneLast4 : ''}</div></td>
          <td class="nowrap">${fmt.stamps(r.points)}</td><td>${r.active ? '' : html`<span class="badge danger">Disabled</span>`}</td></tr>`)}</tbody></table></div>`) : '<p class="muted small">No members found.</p>';
      } catch (e) { toast(e.message, 'error'); }
    }, 250);
  });
  $('searchResults').addEventListener('click', (e) => { const tr = e.target.closest('[data-pick]'); if (tr) lookupManual(Number(tr.dataset.pick)); });

  // ---------- recent / undo ----------
  async function loadRecent() {
    const { transactions, selfVoidMinutes } = await api('/staff/recent');
    $('selfVoid').textContent = selfVoidMinutes;
    const canVoidAny = ctx.user.role !== 'cashier';
    $('recent').innerHTML = transactions.length ? String(html`${transactions.map((t) => {
      const undoable = !t.voided && (canVoidAny || Date.now() - t.createdAt < selfVoidMinutes * 60000);
      return html`<tr class="${raw(t.voided ? 'voided' : '')}"><td class="nowrap">${fmt.dateTime(t.createdAt)}</td><td>${t.locationName || ''}</td><td>${t.customerName}</td><td>${t.description}</td>
        <td class="${raw(t.points >= 0 ? 'pts-pos' : 'pts-neg')}">${fmt.pts(t.points)}</td>
        <td>${t.voided ? html`<span class="badge">Undone</span>` : undoable ? html`<button class="btn btn-ghost btn-sm" data-void="${t.id}">Undo</button>` : ''}</td></tr>`;
    })}`) : '<tr><td colspan="6" class="muted">Nothing yet this shift.</td></tr>';
  }
  $('refreshRecent').onclick = () => loadRecent().catch((e) => toast(e.message, 'error'));
  $('recent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-void]'); if (!b) return;
    modal({
      title: 'Undo transaction', submitLabel: 'Undo', danger: true,
      body: 'This reverses the stamp or reward. The reason is recorded.',
      fields: [{ name: 'reason', label: 'Reason', value: 'Wrong wash package selected' }],
      onSubmit: (v) => api(`/staff/transactions/${b.dataset.void}/void`, { method: 'POST', body: v }),
    }).then((out) => { if (out) { toast('Transaction undone', 'ok'); loadRecent(); current = null; render(); } });
  });

  // ---------- init ----------
  (async () => {
    ctx = await api('/staff/context');
    $('who').textContent = ctx.user.name + ' · ' + ctx.user.role;
    if (ctx.user.role !== 'cashier') $('adminLink').classList.remove('hidden');
    if (ctx.canManualLookup) $('manualCard').classList.remove('hidden');
    renderLocations();
    loadRecent();
    $('codeInput').focus();
  })().catch((e) => toast(e.message, 'error'));
})();
