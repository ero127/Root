'use strict';
(function () {
  const { api, html, raw, toast, modal, fmt, TX_LABEL, REWARD_ICON } = window.GCW;
  const main = document.getElementById('main');
  let me = null;
  const isOwner = () => me.role === 'owner';
  const set = (h) => { main.innerHTML = String(h); };
  const ptsCls = (n) => raw(n >= 0 ? 'pts-pos' : 'pts-neg');
  const ownerNote = () => (isOwner() ? '' : html`<div class="alert info">Only the owner can change these. You can view them.</div>`);

  // ---------- router ----------
  const routes = { overview, customers, customer, transactions, rewards: () => catalog('rewards'), services: () => catalog('services'), locations: locationsPage, employees, settings, wallet: walletPage, audit };
  async function route() {
    const [name, arg] = (location.hash.slice(1) || 'overview').split('/');
    const fn = routes[name] || overview;
    document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === name || (name === 'customer' && b.dataset.nav === 'customers')));
    try { await fn(arg); } catch (e) { set(html`<div class="alert danger">${e.message}</div>`); }
    window.scrollTo(0, 0);
  }
  document.getElementById('sidebar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-nav]'); if (b) location.hash = b.dataset.nav;
  });
  window.addEventListener('hashchange', route);

  function pager(total, page, size, onPage) {
    const pages = Math.max(1, Math.ceil(total / size));
    setTimeout(() => {
      main.querySelector('[data-prev]')?.addEventListener('click', () => onPage(page - 1));
      main.querySelector('[data-next]')?.addEventListener('click', () => onPage(page + 1));
    });
    return html`<div class="pager"><span class="small muted">${fmt.num(total)} total · page ${page} of ${pages}</span>
      <button class="btn btn-ghost btn-sm" data-prev ${raw(page <= 1 ? 'disabled' : '')}>‹ Prev</button>
      <button class="btn btn-ghost btn-sm" data-next ${raw(page >= pages ? 'disabled' : '')}>Next ›</button></div>`;
  }

  function barChart(daily) {
    const W = 600; const H = 180; const pad = 24;
    const max = Math.max(4, ...daily.map((d) => d.visits));
    const bw = (W - pad) / daily.length;
    const bars = daily.map((d, i) => {
      const h = ((H - pad - 8) * d.visits) / max;
      const label = new Date(d.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `<rect class="bar" x="${(pad + i * bw + 2).toFixed(1)}" y="${(H - pad - h).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${label}: ${d.visits} washes</title></rect>` +
        (i % 5 === 0 || i === daily.length - 1 ? `<text x="${(pad + i * bw + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="${i === daily.length - 1 ? 'end' : 'middle'}">${label}</text>` : '');
    }).join('');
    const grid = [0, 0.5, 1].map((f) => { const y = (H - pad - (H - pad - 8) * f).toFixed(1); return `<line class="grid-line" x1="${pad}" x2="${W}" y1="${y}" y2="${y}"/><text x="0" y="${y}" dy="3">${Math.round(max * f)}</text>`; }).join('');
    return raw(`<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Washes per day, last 30 days">${grid}${bars}</svg>`);
  }

  // ---------- overview ----------
  async function overview() {
    const s = await api('/admin/stats');
    const kpi = (k, v, d) => html`<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
    set(html`<h1>Overview</h1>
      <div class="grid grid-4">
        ${kpi('Members', fmt.num(s.members), `+${fmt.num(s.newMembers30)} in the last 30 days`)}
        ${kpi('Washes today', fmt.num(s.visitsToday), `${fmt.num(s.visits7)} this week · ${fmt.num(s.visits30)} in 30 days`)}
        ${kpi('Repeat customers', s.repeatRate90 + '%', 'Members with 2+ washes in 90 days')}
        ${kpi('Free washes redeemed', fmt.num(s.redemptions30), `${fmt.stamps(s.pointsRedeemed30)} used in 30 days`)}
        ${kpi('Stamps given', fmt.num(s.pointsIssued30), 'Last 30 days')}
        ${kpi('Unused stamps', fmt.num(s.outstandingPoints), 'On customer cards (good 12 months each)')}
        ${kpi('Manual entries', fmt.num(s.manual30), 'Without QR scan, last 30 days')}
        ${kpi('Voided', fmt.num(s.voids30), 'Transactions undone, last 30 days')}
      </div>
      <div class="grid grid-2" >
        <div class="card"><h2>Washes per day (last 30 days)</h2>${barChart(s.daily)}</div>
        <div class="card"><h2>By location (30 days)</h2>
          <table><thead><tr><th>Location</th><th>Washes</th><th>Rewards</th></tr></thead><tbody>${s.byLocation.map((l) => html`<tr><td>${l.name}</td><td><b>${fmt.num(l.washes || 0)}</b></td><td>${fmt.num(l.redemptions || 0)}</td></tr>`)}</tbody></table></div>
        <div class="card"><h2>Most popular rewards (90 days)</h2>
          ${s.topRewards.length ? html`<table><tbody>${s.topRewards.map((r) => html`<tr><td>${r.name}</td><td class="nowrap"><b>${r.n}</b> redeemed</td></tr>`)}</tbody></table>` : html`<p class="muted">No redemptions yet.</p>`}
          <p class="hint">Watch <b>Manual entries</b> and <b>Voided</b>: a sudden rise can point to misuse. Check the Employees page for per-person activity.</p></div>
      </div>`);
    main.querySelector('.grid-2').classList.add('section-gap');
  }

  // ---------- customers ----------
  let custState = { q: '', page: 1, sort: 'recent' };
  async function customers() {
    const { q, page, sort } = custState;
    const data = await api(`/admin/customers?q=${encodeURIComponent(q)}&page=${page}&sort=${sort}`);
    set(html`<div class="row between"><h1>Customers</h1>${isOwner() || me.role === 'manager' ? html`<span class="small muted">Click a customer to view history, adjust stamps or transfer a paper card.</span>` : ''}</div>
      <div class="toolbar"><input id="cq" placeholder="Search name, email, phone or member #" value="${q}">
        <select id="csort"><option value="recent">Newest</option><option value="points">Most stamps</option><option value="name">Name A–Z</option></select></div>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Name</th><th>Member #</th><th>Phone</th><th>Stamps</th><th>Washes</th><th>Last visit</th><th>Status</th></tr></thead>
      <tbody>${data.customers.map((c) => html`<tr class="clickable" data-id="${c.id}"><td><b>${c.name}</b><div class="small muted">${c.email}</div></td>
        <td class="nowrap">${fmt.member(c.memberNumber)}</td><td class="nowrap">${fmt.phone(c.phone)}</td><td><b>${fmt.num(c.points)}</b></td><td>${c.visits}</td>
        <td class="nowrap">${fmt.ago(c.lastVisitAt)}</td><td>${c.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge danger">Disabled</span>`}</td></tr>`)}
      ${data.customers.length ? '' : html`<tr><td colspan="7" class="muted">No customers found.</td></tr>`}</tbody></table></div>
      ${pager(data.total, page, data.pageSize, (p) => { custState.page = p; customers(); })}</div>`);
    const cq = document.getElementById('cq'); const cs = document.getElementById('csort');
    cs.value = sort;
    let t; cq.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { custState = { ...custState, q: cq.value, page: 1 }; customers().then(() => { const el = document.getElementById('cq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }); }, 300); });
    cs.onchange = () => { custState = { ...custState, sort: cs.value, page: 1 }; customers(); };
    main.querySelector('tbody').addEventListener('click', (e) => { const tr = e.target.closest('[data-id]'); if (tr) location.hash = 'customer/' + tr.dataset.id; });
  }

  function txTable(txs, { showCustomer = true } = {}) {
    return html`<div class="table-wrap"><table><thead><tr><th>Date</th><th>Location</th>${showCustomer ? html`<th>Customer</th>` : ''}<th>Type</th><th>Description</th><th>Stamps</th><th>Employee</th><th>Method</th><th></th></tr></thead>
      <tbody>${txs.map((t) => html`<tr class="${raw(t.voided ? 'voided' : '')}"><td class="nowrap">${fmt.dateTime(t.createdAt)}</td><td class="small">${t.locationName || ''}</td>
        ${showCustomer ? html`<td><a href="#customer/${t.customerId}">${t.customerName}</a></td>` : ''}
        <td><span class="badge">${TX_LABEL[t.type]}</span></td><td>${t.description}${t.note ? html`<div class="small muted">${t.note}</div>` : ''}${t.voided ? html`<div class="small muted">Voided: ${t.voidReason}</div>` : ''}</td>
        <td class="${ptsCls(t.points)}">${fmt.pts(t.points)}</td><td>${t.employeeName || html`<span class="muted">System</span>`}</td>
        <td>${t.method === 'manual' ? html`<span class="badge warn">manual</span>` : t.method === 'qr' ? html`<span class="badge ok">QR</span>` : t.method === 'wallet' ? html`<span class="badge ok">wallet</span>` : ''}</td>
        <td>${t.voided ? html`<span class="badge">voided</span>` : t.type === 'expire' ? '' : html`<button class="btn btn-ghost btn-sm" data-void="${t.id}">Void</button>`}</td></tr>`)}
      ${txs.length ? '' : html`<tr><td colspan="9" class="muted">No transactions.</td></tr>`}</tbody></table></div>`;
  }
  // One delegated listener for every "Void" button; each page sets what to reload afterwards.
  let voidAfter = null;
  const bindVoid = (after) => { voidAfter = after; };
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-void]'); if (!b) return;
    modal({
      title: 'Void transaction', danger: true, submitLabel: 'Void transaction',
      body: 'This reverses the stamps on the customer\'s card. The reason is saved in the audit log.',
      fields: [{ name: 'reason', label: 'Reason', required: true }],
      onSubmit: (v) => api(`/admin/transactions/${b.dataset.void}/void`, { method: 'POST', body: v }),
    }).then((out) => { if (out) { toast('Transaction voided', 'ok'); voidAfter?.(); } });
  });

  async function customer(id) {
    const { customer: c, stats, transactions: txs, stampDates } = await api('/admin/customers/' + id);
    const ne = stampDates && stampDates.nextExpiry;
    set(html`<p><a href="#customers">‹ All customers</a></p>
      <div class="card"><div class="detail-head">
        <div><h1>${c.name} ${c.active ? '' : html`<span class="badge danger">Disabled</span>`}</h1>
          <dl class="kv"><dt>Member #</dt><dd>${fmt.member(c.memberNumber)}</dd><dt>Email</dt><dd>${c.email}</dd><dt>Phone</dt><dd>${fmt.phone(c.phone)}</dd>
          <dt>Joined</dt><dd>${fmt.date(c.createdAt)}</dd><dt>Last sign-in</dt><dd>${fmt.dateTime(c.lastLoginAt)}</dd><dt>Marketing</dt><dd>${c.marketingOptIn ? 'Opted in' : 'No'}</dd></dl></div>
        <div class="grid grid-3" id="cstats">
          <div class="kpi"><div class="k">Stamps</div><div class="v">${fmt.num(c.points)}</div>${ne ? html`<div class="d">${fmt.num(ne.count)} expire${ne.count === 1 ? 's' : ''} ${fmt.date(ne.at)}</div>` : ''}</div>
          <div class="kpi"><div class="k">Washes</div><div class="v">${fmt.num(stats.totalVisits)}</div><div class="d">Last ${fmt.ago(stats.lastVisitAt)}</div></div>
          <div class="kpi"><div class="k">Free washes used</div><div class="v">${fmt.num(stats.rewardsRedeemed)}</div><div class="d">${fmt.stamps(c.lifetimePoints)} earned in total</div></div>
        </div></div>
        <div class="row" id="cactions">
          <button class="btn btn-primary btn-sm" data-act="adjust">± Adjust stamps</button>
          <button class="btn btn-sun btn-sm" data-act="legacy">📇 Transfer paper card</button>
          <button class="btn btn-ghost btn-sm" data-act="edit">Edit details</button>
          <button class="btn btn-ghost btn-sm" data-act="reset">Reset password</button>
          <button class="btn btn-ghost btn-sm" data-act="revoke">Revoke QR codes</button>
          <button class="btn btn-ghost btn-sm" data-act="toggle">${c.active ? 'Disable account' : 'Enable account'}</button>
        </div></div>
      <div class="card"><h2>History</h2>${txTable(txs, { showCustomer: false })}</div>`);
    const reload = () => customer(id);
    bindVoid(reload);
    document.getElementById('cactions').addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
      if (act === 'legacy') {
        const out = await modal({
          title: 'Transfer a paper punch card',
          body: html`<p class="muted">Count the stamps (punches) on the customer's paper card. Each one becomes one stamp on their digital card. Then punch through or keep the paper card so it can't be used again.</p>`,
          submitLabel: 'Transfer stamps',
          fields: [
            { name: 'stamps', label: 'Number of stamps on the card (1–9)', type: 'number', required: true, attrs: 'min="1" max="20"' },
            { name: 'reason', label: 'Card details (e.g. "first stamp Sept 20, 2025, card kept")', required: true },
          ],
          onSubmit: (v) => api(`/admin/customers/${id}/adjust`, { method: 'POST', body: { kind: 'legacy', stamps: Number(v.stamps), reason: v.reason } }),
        });
        if (out) { toast('Paper card stamps transferred', 'ok'); reload(); }
      } else if (act === 'adjust') {
        const out = await modal({
          title: 'Adjust stamps',
          body: 'Use a positive number to add stamps, negative to remove them.',
          submitLabel: 'Save adjustment',
          fields: [
            { name: 'points', label: 'Stamps (+/−)', type: 'number', required: true },
            { name: 'reason', label: 'Reason', required: true },
          ],
          onSubmit: (v) => api(`/admin/customers/${id}/adjust`, { method: 'POST', body: { points: Number(v.points), reason: v.reason } }),
        });
        if (out) { toast('Stamps updated', 'ok'); reload(); }
      } else if (act === 'edit') {
        const out = await modal({
          title: 'Edit customer', fields: [
            { name: 'firstName', label: 'First name', value: c.firstName }, { name: 'lastName', label: 'Last name', value: c.lastName },
            { name: 'email', label: 'Email', type: 'email', value: c.email }, { name: 'phone', label: 'Phone', value: fmt.phone(c.phone) }],
          onSubmit: (v) => api('/admin/customers/' + id, { method: 'PATCH', body: v }),
        });
        if (out) { toast('Saved', 'ok'); reload(); }
      } else if (act === 'reset') {
        const out = await modal({ title: 'Reset password?', body: 'A temporary password will be created and the customer will be signed out everywhere. Give it to them in person.', submitLabel: 'Create temporary password',
          onSubmit: () => api(`/admin/customers/${id}/reset-password`, { method: 'POST', body: {} }) });
        if (out) await modal({ title: 'Temporary password', body: html`<p>Give this to the customer and ask them to change it under Account → Change password:</p><p class="center"><code class="big-code">${out.temporaryPassword}</code></p>`, onSubmit: null, cancelLabel: 'Close' });
      } else if (act === 'revoke') {
        const out = await modal({ title: 'Revoke QR codes?', body: 'Any QR code currently on the customer\'s screen (or in a screenshot) stops working immediately. Their app will show a new code automatically.', submitLabel: 'Revoke', danger: true,
          onSubmit: () => api(`/admin/customers/${id}/revoke-qr`, { method: 'POST', body: {} }) });
        if (out) toast('QR codes revoked', 'ok');
      } else if (act === 'toggle') {
        const out = await modal({ title: c.active ? 'Disable account?' : 'Enable account?', body: c.active ? 'The customer will be signed out and their codes will not scan. Stamps are kept.' : 'The customer will be able to sign in and earn again.', danger: c.active, submitLabel: c.active ? 'Disable' : 'Enable',
          onSubmit: () => api('/admin/customers/' + id, { method: 'PATCH', body: { active: !c.active } }) });
        if (out) reload();
      }
    });
  }

  // ---------- transactions ----------
  let txState = { page: 1, type: '', method: '', employee: '', location: '', from: '', to: '', voided: '' };
  async function transactions() {
    const qs = new URLSearchParams(Object.entries(txState).filter(([, v]) => v !== '' && v != null)).toString();
    const [data, emps, locs] = await Promise.all([api('/admin/transactions?' + qs), api('/admin/employees'), api('/admin/locations')]);
    set(html`<div class="row between"><h1>Transactions</h1><a class="btn btn-ghost btn-sm" href="/api/admin/transactions.csv?${qs}" download>⬇ Export CSV</a></div>
      <div class="toolbar">
        <select id="f_type"><option value="">All types</option>${Object.entries(TX_LABEL).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
        <select id="f_method"><option value="">Any method</option><option value="qr">QR scan</option><option value="wallet">Wallet card</option><option value="manual">Manual</option><option value="system">System</option></select>
        <select id="f_location"><option value="">All locations</option>${locs.items.map((l) => html`<option value="${l.id}">${l.name}</option>`)}</select>
        <select id="f_employee"><option value="">All employees</option>${emps.employees.map((e) => html`<option value="${e.id}">${e.name}</option>`)}</select>
        <input type="date" id="f_from" aria-label="From date"><input type="date" id="f_to" aria-label="To date">
        <label class="check small"><input type="checkbox" id="f_voided"> Voided only</label>
      </div>
      <div class="card">${txTable(data.transactions)}${pager(data.total, data.page, data.pageSize, (p) => { txState.page = p; transactions(); })}</div>`);
    for (const k of ['type', 'method', 'location', 'employee', 'from', 'to']) {
      const el = document.getElementById('f_' + k); el.value = txState[k];
      el.onchange = () => { txState = { ...txState, [k]: el.value, page: 1 }; transactions(); };
    }
    const v = document.getElementById('f_voided'); v.checked = txState.voided === '1';
    v.onchange = () => { txState = { ...txState, voided: v.checked ? '1' : '', page: 1 }; transactions(); };
    bindVoid(transactions);
  }

  // ---------- rewards & services ----------
  async function catalog(kind) {
    const isRewards = kind === 'rewards';
    const { items } = await api('/admin/' + kind);
    set(html`<div class="row between"><h1>${isRewards ? 'Rewards' : 'Wash packages'}</h1>${isOwner() ? html`<button class="btn btn-primary" data-new>+ Add ${isRewards ? 'reward' : 'package'}</button>` : ''}</div>
      ${ownerNote()}
      <p class="muted">${isRewards ? 'What customers can redeem their stamps for. Turning a reward off hides it but keeps its history.' : 'What cashiers pick when stamping a card. Every wash earns 1 stamp per visit; the package is recorded for your reports.'}</p>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Name</th>${isRewards ? html`<th>Type</th><th>Cost</th>` : html`<th>Price</th><th>Earns</th>`}<th>Order</th><th>Status</th><th></th></tr></thead>
      <tbody>${items.map((it) => html`<tr><td><b>${isRewards ? (REWARD_ICON[it.kind] || '') + ' ' : ''}${it.name}</b><div class="small muted">${it.description}</div></td>
        ${isRewards ? html`<td><span class="badge">${it.kind.replace('_', ' ')}</span></td><td><b>${fmt.stamps(it.points_cost)}</b></td>` : html`<td>${it.price_cents ? fmt.money(it.price_cents) : html`<span class="muted">not set</span>`}</td><td class="pts-pos">1 stamp</td>`}
        <td>${it.sort_order}</td><td>${it.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Off</span>`}</td>
        <td>${isOwner() ? html`<button class="btn btn-ghost btn-sm" data-edit="${it.id}">Edit</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
    const form = (it = {}) => modal({
      title: (it.id ? 'Edit ' : 'New ') + (isRewards ? 'reward' : 'wash package'),
      fields: [
        { name: 'name', label: 'Name', value: it.name, required: true },
        { name: 'description', label: 'Description', value: it.description },
        ...(isRewards ? [
          { name: 'kind', label: 'Type', type: 'select', value: it.kind || 'free_wash', options: [{ value: 'free_wash', label: 'Free wash' }, { value: 'discount', label: 'Discount' }, { value: 'service', label: 'Service / upgrade' }, { value: 'other', label: 'Other' }] },
          { name: 'pointsCost', label: 'Stamps needed', type: 'number', value: it.points_cost, required: true, attrs: 'min="1"' },
        ] : [
          { name: 'price', label: 'Price ($)', type: 'number', value: it.price_cents != null ? (it.price_cents / 100).toFixed(2) : '', attrs: 'min="0" step="0.01"' },
        ]),
        { name: 'sortOrder', label: 'Display order', type: 'number', value: it.sort_order ?? 0 },
        { name: 'active', label: 'Active (visible to customers and cashiers)', type: 'checkbox', value: it.id ? !!it.active : true },
      ],
      onSubmit: (v) => {
        const body = { ...v, sortOrder: Number(v.sortOrder || 0) };
        if (isRewards) body.pointsCost = Number(v.pointsCost);
        else { body.priceCents = Math.round(Number(v.price || 0) * 100); delete body.price; }
        return api(`/admin/${kind}${it.id ? '/' + it.id : ''}`, { method: it.id ? 'PATCH' : 'POST', body });
      },
    }).then((out) => { if (out) { toast('Saved', 'ok'); catalog(kind); } });
    main.querySelector('[data-new]')?.addEventListener('click', () => form());
    main.querySelector('tbody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-edit]'); if (b) form(items.find((x) => x.id === Number(b.dataset.edit)));
    });
  }

  // ---------- locations ----------
  async function locationsPage() {
    const { items } = await api('/admin/locations');
    set(html`<div class="row between"><h1>Locations</h1>${isOwner() ? html`<button class="btn btn-primary" data-new>+ Add location</button>` : ''}</div>
      ${ownerNote()}
      <p class="muted">Rewards work at every active location, and every transaction records where it happened. Registers know their location automatically: from the employee's <b>Works at</b> setting (Employees page), or by scanning the location code stuck at the register.</p>
      <p><a class="btn btn-ghost btn-sm" href="/register-codes">🖨 Print register location codes</a></p>
      <div class="alert info"><b>"Nearby" alerts:</b> customers with the card in Apple Wallet can see it on their iPhone lock screen when they're near a car wash, with how many stamps they have left (for example "Only 3 more stamps to your free wash!"). To turn it on, stand at the car wash with your phone, open this page and tap <b>📍 I'm here</b>. Or copy the numbers from Google Maps (right-click the car wash) into Edit.</div>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Name</th><th>Address</th><th>Phone</th><th>"Nearby" alert</th><th>Status</th><th></th></tr></thead>
      <tbody>${items.map((l) => html`<tr><td><b>${l.name}</b></td><td>${l.address}</td><td class="nowrap">${l.phone}</td>
        <td>${l.latitude != null ? html`<span class="badge ok">On</span> <a class="small" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${l.latitude},${l.longitude}">check on map</a>` : html`<span class="badge">Off: no GPS position</span>`}
          ${isOwner() ? html`<div><button class="btn btn-ghost btn-sm" data-here="${l.id}">📍 I'm here: use my position</button></div>` : ''}</td>
        <td>${l.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Off</span>`}</td>
        <td>${isOwner() ? html`<button class="btn btn-ghost btn-sm" data-edit="${l.id}">Edit</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
    const form = (l = {}) => modal({
      title: l.id ? 'Edit location' : 'New location',
      fields: [
        { name: 'name', label: 'Short name (shown to cashiers)', value: l.name, required: true },
        { name: 'address', label: 'Address', value: l.address },
        { name: 'phone', label: 'Phone', value: l.phone },
        { name: 'latitude', label: 'Latitude (GPS, optional)', value: l.latitude ?? '', hint: 'For "nearby" alerts. In Google Maps, right-click the car wash and click the numbers to copy them: the first is latitude.' },
        { name: 'longitude', label: 'Longitude (GPS, optional)', value: l.longitude ?? '', hint: 'The second number, e.g. -118.25' },
        { name: 'sortOrder', label: 'Display order', type: 'number', value: l.sort_order ?? 0 },
        { name: 'active', label: 'Active', type: 'checkbox', value: l.id ? !!l.active : true },
      ],
      onSubmit: (v) => api(`/admin/locations${l.id ? '/' + l.id : ''}`, { method: l.id ? 'PATCH' : 'POST', body: { ...v, sortOrder: Number(v.sortOrder || 0) } }),
    }).then((out) => { if (out) { toast('Saved', 'ok'); locationsPage(); } });
    main.querySelector('[data-new]')?.addEventListener('click', () => form());
    main.querySelector('tbody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-edit]'); if (b) form(items.find((x) => x.id === Number(b.dataset.edit)));
      const h = e.target.closest('[data-here]'); if (!h) return;
      const loc = items.find((x) => x.id === Number(h.dataset.here));
      if (!navigator.geolocation) { toast('This browser can\'t share your position.', 'error'); return; }
      h.disabled = true; h.textContent = 'Finding your position…';
      navigator.geolocation.getCurrentPosition(async (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (accuracy > 150) { toast(`Position is only accurate to ${Math.round(accuracy)} m. Go outside or turn on Wi-Fi and try again.`, 'error'); locationsPage(); return; }
        const ok = await modal({ title: 'Save this position?', submitLabel: 'Save',
          body: `${latitude.toFixed(5)}, ${longitude.toFixed(5)} (accurate to about ${Math.round(accuracy)} m) for ${loc.name}. Only save this while you're at ${loc.address || loc.name}.`,
          onSubmit: () => api('/admin/locations/' + loc.id, { method: 'PATCH', body: { latitude, longitude } }) });
        if (ok) toast(`"Nearby" alerts are on for ${loc.name}`, 'ok');
        locationsPage();
      }, (err) => { toast(err.code === 1 ? 'Allow location access for this site, then try again.' : 'Couldn\'t get your position. Try again outside.', 'error'); locationsPage(); },
      { enableHighAccuracy: true, timeout: 20000 });
    });
  }

  // ---------- employees ----------
  async function employees() {
    const [{ employees: list }, { items: locItems }] = await Promise.all([api('/admin/employees'), api('/admin/locations')]);
    const locs = [{ value: '', label: 'Any location (register asks)' }, ...locItems.filter((l) => l.active).map((l) => ({ value: l.id, label: l.name }))];
    const locName = (id) => locItems.find((l) => l.id === id)?.name || 'Any';
    set(html`<div class="row between"><h1>Employees</h1>${isOwner() ? html`<button class="btn btn-primary" data-new>+ Add employee</button>` : ''}</div>
      ${ownerNote()}
      <p class="muted">Only signed-in employees can add stamps or redeem free washes. <b>Cashiers</b> use the register and must scan a live QR code. <b>Managers</b> can also look up members by phone, adjust stamps, void transactions and view reports. <b>Owners</b> control everything, including employees, rewards and settings.</p>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Works at</th><th>Washes (30d)</th><th>Redemptions (30d)</th><th>Manual (30d)</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead>
      <tbody>${list.map((e) => html`<tr><td><b>${e.name}</b><div class="small muted">${e.email}</div></td><td><span class="badge ${raw(e.role === 'owner' ? 'dark' : '')}">${e.role}</span></td>
        <td>${locName(e.homeLocationId)}</td><td>${e.earns30}</td><td>${e.redeems30}</td><td>${e.manual30 ? html`<span class="badge warn">${e.manual30}</span>` : '0'}</td>
        <td class="nowrap">${fmt.dateTime(e.lastLoginAt)}</td><td>${e.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge danger">Deactivated</span>`}</td>
        <td>${isOwner() ? html`<button class="btn btn-ghost btn-sm" data-edit="${e.id}">Edit</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
    const roles = [{ value: 'cashier', label: 'Cashier' }, { value: 'manager', label: 'Manager' }, { value: 'owner', label: 'Owner' }];
    main.querySelector('[data-new]')?.addEventListener('click', () => modal({
      title: 'Add employee', submitLabel: 'Create account',
      fields: [
        { name: 'firstName', label: 'First name', required: true }, { name: 'lastName', label: 'Last name' },
        { name: 'email', label: 'Email (used to sign in)', type: 'email', required: true },
        { name: 'phone', label: 'Phone', hint: 'Used to stop employees from stamping their own rewards account.' },
        { name: 'role', label: 'Role', type: 'select', value: 'cashier', options: roles },
        { name: 'locationId', label: 'Works at', type: 'select', value: '', options: locs, hint: 'Their register picks this location automatically when they sign in.' },
        { name: 'password', label: 'Temporary password', type: 'text', hint: 'At least 8 characters with a letter and a number.' },
      ],
      onSubmit: (v) => api('/admin/employees', { method: 'POST', body: v }),
    }).then((out) => { if (out) { toast('Employee added', 'ok'); employees(); } }));
    main.querySelector('tbody').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-edit]'); if (!b) return;
      const e = list.find((x) => x.id === Number(b.dataset.edit));
      modal({
        title: 'Edit ' + e.name,
        fields: [
          { name: 'firstName', label: 'First name', value: e.firstName }, { name: 'lastName', label: 'Last name', value: e.lastName },
          { name: 'phone', label: 'Phone', value: fmt.phone(e.phone) },
          { name: 'role', label: 'Role', type: 'select', value: e.role, options: roles },
          { name: 'locationId', label: 'Works at', type: 'select', value: e.homeLocationId || '', options: locs, hint: 'Their register picks this location automatically when they sign in.' },
          { name: 'password', label: 'New password (leave blank to keep)', type: 'text' },
          { name: 'active', label: 'Active (can sign in)', type: 'checkbox', value: e.active },
        ],
        onSubmit: (v) => { const body = { ...v }; if (!body.password) delete body.password; return api('/admin/employees/' + e.id, { method: 'PATCH', body }); },
      }).then((out) => { if (out) { toast('Saved', 'ok'); employees(); } });
    });
  }

  // ---------- wallet cards ----------
  async function walletPage() {
    const w = await api('/admin/wallet');
    const g = w.google;
    const a = w.apple;
    const fromEnv = g.source === 'environment';
    const step = (n, body) => html`<li>${body}</li>`;
    set(html`<h1>Wallet cards</h1>
      <p class="muted">Customers can keep their punch card in their phone's wallet, next to their payment cards. Nothing to download, and the card updates itself when they get a stamp.</p>
      <div class="grid grid-2">
        <div class="card"><h2>Google Wallet <span class="small muted">(Samsung and other Android phones) · free</span></h2>
          ${g.enabled ? html`<div class="alert ok">✅ <b>Connected.</b> Android customers see "Add to Google Wallet" on their rewards page.</div>`
            : html`<div class="alert warn">Not connected yet. Missing: ${g.missing.join(', ')}.</div>`}
          ${g.issuerId || g.serviceAccountEmail ? html`<dl class="kv"><dt>Issuer ID</dt><dd>${g.issuerId || '—'}</dd><dt>Key file</dt><dd>${g.serviceAccountEmail || '—'}</dd></dl>` : ''}
          ${fromEnv ? html`<p class="hint">These keys are set in the server's environment settings, so they're changed there, not here.</p>`
            : !isOwner() ? ownerNote()
            : html`<form id="gform" class="section-gap">
              <div class="form-error hidden"></div>
              <div class="field"><label for="g_issuer">Issuer ID</label><input id="g_issuer" inputmode="numeric" autocomplete="off" placeholder="${g.issuerId || 'e.g. 3388000000012345678'}"><div class="hint">From the Google Pay &amp; Wallet Console → Google Wallet API.</div></div>
              <div class="field"><label for="g_file">Service account key file (.json)</label><input id="g_file" type="file" accept=".json,application/json"><div class="hint">${g.serviceAccountEmail ? 'Already uploaded. Choose a file only to replace it.' : 'The file Google Cloud downloads when you create a JSON key.'} It's stored safely on the server and never shown again.</div></div>
              <div class="row"><button class="btn btn-primary" type="submit">Save</button>
                ${g.serviceAccountEmail ? html`<button class="btn btn-ghost" type="button" id="g_test">Test connection</button><button class="btn btn-ghost" type="button" id="g_remove">Disconnect</button>` : ''}</div>
            </form>`}
        </div>
        <div class="card"><h2>How to get the Google keys</h2>
          <p class="muted small">Sign in with the business's Google account. About 20 minutes.</p>
          <ol class="howto small">
            ${step('1.', html`Open the <a href="https://pay.google.com/business/console" target="_blank" rel="noopener">Google Pay &amp; Wallet Console</a>, set up the business profile, open <b>Google Wallet API</b> and copy the <b>Issuer ID</b>.`)}
            ${step('2.', html`In <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud</a>, create a project (e.g. "Classic Rewards").`)}
            ${step('3.', html`Turn on the <a href="https://console.cloud.google.com/apis/library/walletobjects.googleapis.com" target="_blank" rel="noopener">Google Wallet API</a> (click Enable).`)}
            ${step('4.', html`Go to <a href="https://console.cloud.google.com/iam-admin/serviceaccounts" target="_blank" rel="noopener">Service accounts</a> → <b>Create service account</b> (name it "rewards-wallet") → open it → <b>Keys → Add key → JSON</b>. A .json file downloads.`)}
            ${step('5.', html`Back in the Wallet Console → <b>Users</b>, invite the service account's email (ends in iam.gserviceaccount.com) as <b>Developer</b>.`)}
            ${step('6.', html`Here: paste the Issuer ID, choose the .json file, <b>Save</b>, then <b>Test connection</b>.`)}
            ${step('7.', html`In the Wallet Console, <b>request publishing access</b>. Until Google approves it (usually a few days), only test accounts added in the console can save the card.`)}
          </ol>
        </div>
        <div class="card"><h2>Apple Wallet <span class="small muted">(iPhone) · $99/year Apple Developer account</span></h2>
          ${a.enabled ? html`<div class="alert ok">✅ <b>Connected.</b> iPhone customers see "Add to Apple Wallet" on their rewards page.</div>`
            : html`<div class="alert warn">Not connected yet.${a.missing.length && a.source ? html` Missing: ${a.missing.join(', ')}.` : ''}</div>`}
          ${a.enabled && !a.autoUpdate ? html`<div class="alert info">Cards only update when re-added until the site has its https address (PUBLIC_URL).</div>` : ''}
          ${a.passTypeId ? html`<dl class="kv"><dt>Pass Type ID</dt><dd>${a.passTypeId}</dd><dt>Team ID</dt><dd>${a.teamId || '—'}</dd>
            ${a.certExpires ? html`<dt>Certificate expires</dt><dd>${fmt.date(a.certExpires)}${a.certExpires - Date.now() < 30 * 864e5 ? html` <span class="badge">renew soon</span>` : ''}</dd>` : ''}</dl>` : ''}
          ${a.source === 'environment' ? html`<p class="hint">These keys are set in the server's environment settings, so they're changed there, not here.</p>`
            : !isOwner() ? ownerNote()
            : html`<div class="section-gap">
              <div class="form-error hidden" id="a_err"></div>
              <div class="field"><label>Step 3 · Request file for Apple</label>
                <div class="row"><button class="btn btn-ghost" type="button" id="a_csr">⬇️ Download request file</button></div>
                <div class="hint">${a.requestMade ? 'Already made. Downloading again gives the same file.' : 'The website makes it for you. No Mac needed.'}</div></div>
              <form id="aform"><div class="field"><label for="a_file">Step 5 · Certificate from Apple (pass.cer)</label><input id="a_file" type="file" accept=".cer,.crt,.pem">
                <div class="hint">The Pass Type ID and Team ID are read from it automatically.</div></div>
                <div class="row"><button class="btn btn-primary" type="submit">Upload</button>
                  ${a.passTypeId ? html`<button class="btn btn-ghost" type="button" id="a_test">Test connection</button><button class="btn btn-ghost" type="button" id="a_remove">Disconnect</button>` : ''}</div></form>
              ${a.needsWwdr ? html`<form id="wform" class="section-gap"><div class="alert info">One more file: the website couldn't download Apple's "WWDR G4" certificate by itself. Download <a href="https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer" target="_blank" rel="noopener">AppleWWDRCAG4.cer</a> and upload it here.</div>
                <div class="field"><input id="w_file" type="file" accept=".cer,.crt,.pem"></div><button class="btn btn-primary" type="submit">Upload</button></form>` : ''}
            </div>`}
        </div>
        <div class="card"><h2>How to set up Apple Wallet</h2>
          <p class="muted small">Sign in with the business's Apple account. About 15 minutes once the developer account is approved.</p>
          <ol class="howto small">
            ${step('1.', html`Join the <a href="https://developer.apple.com/programs/enroll/" target="_blank" rel="noopener">Apple Developer Program</a> as an <b>Organization</b>, in the car wash's name ($99/year). Apple asks for the business's free <b>D-U-N-S number</b>. Approval takes a few days to about 2 weeks.`)}
            ${step('2.', html`Open <a href="https://developer.apple.com/account/resources/identifiers/add/passTypeId" target="_blank" rel="noopener">Identifiers → Pass Type IDs</a>. Description: <b>Classic Rewards</b>. Identifier: <b>pass.com.glendalecarwash.rewards</b>. Click <b>Continue</b>, then <b>Register</b>.`)}
            ${step('3.', html`Here: click <b>Download request file</b>. A file named ClassicRewards.certSigningRequest downloads.`)}
            ${step('4.', html`Open <a href="https://developer.apple.com/account/resources/certificates/add" target="_blank" rel="noopener">Certificates → +</a>, choose <b>Pass Type ID Certificate</b>, pick the Pass Type ID from step 2, upload the request file from step 3, then click <b>Download</b>. You get <b>pass.cer</b>.`)}
            ${step('5.', html`Here: choose <b>pass.cer</b>, click <b>Upload</b>, then <b>Test connection</b>.`)}
            ${step('6.', html`Optional, for the "you're nearby" alert: on <a href="#locations">Locations</a>, stand at each car wash and tap <b>📍 I'm here</b>.`)}
            ${step('7.', html`Apple's certificate lasts about a year (the date is shown here). To renew, repeat steps 3–5. Customers keep their cards.`)}
          </ol>
          <p class="hint">No review needed: as soon as it's connected, every iPhone customer can add the card.</p>
        </div>
      </div>`);
    const toB64 = async (file) => { const b = new Uint8Array(await file.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
    const aErr = document.getElementById('a_err');
    const showAErr = (m) => { if (aErr) { aErr.textContent = m; aErr.classList.toggle('hidden', !m); } };
    document.getElementById('a_csr')?.addEventListener('click', async () => {
      showAErr('');
      try {
        const { csr, fileName } = await api('/admin/wallet/apple/request', { method: 'POST', body: {} });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([csr], { type: 'application/pkcs10' })); link.download = fileName;
        document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 5000);
        toast('Request file downloaded. Now upload it at Apple (step 4).', 'ok');
      } catch (ex) { showAErr(ex.message); }
    });
    const certUpload = (formId, inputId, url, done) => document.getElementById(formId)?.addEventListener('submit', async (e) => {
      e.preventDefault(); showAErr('');
      const file = document.getElementById(inputId).files[0];
      if (!file) { showAErr('Choose the certificate file first.'); return; }
      if (file.size > 8000) { showAErr('That file is too big to be a certificate.'); return; }
      const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
      try { const out = await api(url, { method: 'PUT', body: { certificate: await toB64(file) } }); toast(done(out), 'ok'); walletPage(); }
      catch (ex) { showAErr(ex.message); btn.disabled = false; }
    });
    certUpload('aform', 'a_file', '/admin/wallet/apple', (out) => out.apple.enabled ? '✅ Apple Wallet connected' : 'Certificate saved');
    certUpload('wform', 'w_file', '/admin/wallet/apple/wwdr', (out) => out.apple.enabled ? '✅ Apple Wallet connected' : 'Saved');
    document.getElementById('a_test')?.addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Testing…'; showAErr('');
      try { const out = await api('/admin/wallet/apple/test', { method: 'POST', body: {} }); toast('✅ Apple Wallet works. Certificate good until ' + fmt.date(out.certExpires) + '.', 'ok'); }
      catch (ex) { showAErr(ex.message); }
      e.target.disabled = false; e.target.textContent = 'Test connection';
    });
    document.getElementById('a_remove')?.addEventListener('click', async () => {
      const ok = await modal({ title: 'Disconnect Apple Wallet?', danger: true, submitLabel: 'Disconnect',
        body: 'The "Add to Apple Wallet" button disappears and the saved certificate and key are deleted. Cards customers already saved stop updating.',
        onSubmit: () => api('/admin/wallet/apple', { method: 'DELETE' }) });
      if (ok) { toast('Disconnected', 'ok'); walletPage(); }
    });
    const form = document.getElementById('gform'); if (!form) return;
    const err = form.querySelector('.form-error');
    const showErr = (m) => { err.textContent = m; err.classList.toggle('hidden', !m); };
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); showErr('');
      const issuerId = document.getElementById('g_issuer').value.trim();
      const file = document.getElementById('g_file').files[0];
      if (file && file.size > 16000) { showErr('That file is too big to be a Google key file.'); return; }
      const serviceAccountJson = file ? await file.text() : '';
      if (!issuerId && !serviceAccountJson) { showErr('Enter the Issuer ID and/or choose the key file.'); return; }
      try {
        const out = await api('/admin/wallet/google', { method: 'PUT', body: { issuerId, serviceAccountJson } });
        toast(out.google.enabled ? 'Google Wallet connected' : 'Saved', 'ok');
        walletPage();
      } catch (ex) { showErr(ex.message); }
    });
    document.getElementById('g_test')?.addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Testing…'; showErr('');
      try { await api('/admin/wallet/google/test', { method: 'POST', body: {} }); toast('✅ Google accepted the key. The connection works.', 'ok'); }
      catch (ex) { showErr(ex.message); }
      e.target.disabled = false; e.target.textContent = 'Test connection';
    });
    document.getElementById('g_remove')?.addEventListener('click', async () => {
      const ok = await modal({ title: 'Disconnect Google Wallet?', danger: true, submitLabel: 'Disconnect',
        body: 'The "Add to Google Wallet" button disappears and the saved key is deleted. Cards customers already saved stop updating.',
        onSubmit: () => api('/admin/wallet/google', { method: 'DELETE' }) });
      if (ok) { toast('Disconnected', 'ok'); walletPage(); }
    });
  }

  // ---------- settings ----------
  async function settings() {
    const { settings: s, wallet: w } = await api('/admin/settings');
    const walletRow = (name, x, extra) => html`<div class="reward-item"><div class="icon">${x.enabled ? '✅' : '⚪'}</div><div class="info"><b>${name}</b>
      <span class="small muted">${x.enabled ? (extra || 'On. Customers see the button on their rewards page.') : 'Off. Missing: ' + x.missing.join(', ')}</span></div></div>`;
    const dis = raw(isOwner() ? '' : 'disabled');
    set(html`<h1>Settings</h1>${ownerNote()}
      <form id="sform" class="grid grid-2">
        <div class="card"><h2>Business</h2>
          <div class="field"><label>Business name</label><input name="business_name" value="${s.business_name}" ${dis}></div>
          <div class="field"><label>Program name</label><input name="program_name" value="${s.program_name}" ${dis}></div>
          <p class="hint">Addresses and phone numbers are on the <a href="#locations">Locations</a> page.</p>
          <div class="field"><label>Website</label><input name="business_website" value="${s.business_website}" ${dis}></div>
        </div>
        <div class="card"><h2>Stamps</h2>
          <div class="alert info">Every visit earns exactly <b>1 stamp</b>, whatever wash the customer buys.</div>
          <div class="field section-gap"><label>Free stamps for new members</label><input type="number" min="0" max="20" name="signup_bonus" value="${s.signup_bonus}" ${dis}><div class="hint">0 = none. Paper cards don't give one, so the default is 0.</div></div>
          <div class="field"><label>Each stamp expires after (months)</label><input type="number" min="0" max="60" name="stamp_expiry_months" value="${s.stamp_expiry_months}" ${dis}><div class="hint">Counted from the day each stamp is earned; free washes use the oldest stamps first. 0 = stamps never expire. A change applies to stamps earned from now on.</div></div>
          <p class="hint">How many stamps a free wash takes is set on the <a href="#rewards">Rewards</a> page.</p>
        </div>
        <div class="card"><h2>Fraud prevention</h2>
          <div class="field"><label>Minutes between earns for the same customer</label><input type="number" min="0" name="earn_cooldown_minutes" value="${s.earn_cooldown_minutes}" ${dis}><div class="hint">Stops the same code being scanned twice for one wash. 0 = off.</div></div>
          <div class="field"><label>Max stamps per customer per day</label><input type="number" min="0" name="max_earns_per_day" value="${s.max_earns_per_day}" ${dis}><div class="hint">0 = no limit.</div></div>
          <div class="field"><label>QR code lifetime (seconds)</label><input type="number" min="60" max="3600" name="qr_ttl_seconds" value="${s.qr_ttl_seconds}" ${dis}><div class="hint">Codes refresh automatically on the customer's phone and work only once, so screenshots can't be reused.</div></div>
          <div class="field"><label>Largest adjustment a manager can make (stamps)</label><input type="number" min="0" name="max_manual_adjust" value="${s.max_manual_adjust}" ${dis}><div class="hint">Owners have no limit. 0 = no limit.</div></div>
          <div class="field"><label class="check"><input type="checkbox" name="cashier_manual_entry" ${raw(s.cashier_manual_entry === '1' ? 'checked' : '')} ${dis}> <span>Let cashiers add stamps by phone lookup (without a QR scan)</span></label><div class="hint">Off is safest: only managers can then add stamps without a live QR code. Cashiers can never redeem without one.</div></div>
        </div>
        <div class="card"><h2>Phone wallet cards</h2>
          ${walletRow('Apple Wallet', w.apple, w.apple.autoUpdate ? 'On. Cards update themselves when stamps change.' : 'On, but cards only update when re-added: set PUBLIC_URL to the https address.')}
          ${walletRow('Google Wallet', w.google)}
          <p class="hint"><a href="#wallet">Set up wallet cards →</a> Customers never download an app.</p></div>
        ${isOwner() ? html`<div class="card"><h2>Save</h2><p class="muted small">Changes apply immediately and are recorded in the audit log.</p><button class="btn btn-primary btn-block" type="submit">Save settings</button></div>` : ''}
      </form>`);
    document.getElementById('sform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target; const body = {};
      for (const el of f.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
      try { await api('/admin/settings', { method: 'PUT', body }); toast('Settings saved', 'ok'); } catch (ex) { toast(ex.message, 'error'); }
    });
  }

  // ---------- audit ----------
  async function audit(pageArg) {
    const page = Number(pageArg) || 1;
    const { entries } = await api('/admin/audit?page=' + page);
    set(html`<h1>Audit log</h1><p class="muted">Every sign-in by staff, stamp change, void, export and settings change is recorded here and cannot be edited.</p>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Customer / target</th><th>Details</th><th>IP</th></tr></thead>
      <tbody>${entries.map((a) => html`<tr><td class="nowrap">${fmt.dateTime(a.createdAt)}</td><td>${a.actorName || '—'} ${a.actorRole ? html`<span class="badge">${a.actorRole}</span>` : ''}</td>
        <td><b>${a.action}</b></td><td>${a.targetName || ''}</td><td><code class="json">${Object.keys(a.details).length ? JSON.stringify(a.details) : ''}</code></td><td class="small muted">${a.ip || ''}</td></tr>`)}</tbody></table></div>
      <div class="pager"><a class="btn btn-ghost btn-sm ${raw(page <= 1 ? 'hidden' : '')}" href="#audit/${page - 1}">‹ Newer</a>${entries.length === 100 ? html`<a class="btn btn-ghost btn-sm" href="#audit/${page + 1}">Older ›</a>` : ''}</div></div>`);
  }

  // ---------- init ----------
  (async () => {
    me = (await api('/auth/me')).user;
    document.getElementById('who').textContent = me.name + ' · ' + me.role;
    route();
  })().catch((e) => set(html`<div class="alert danger">${e.message}</div>`));
})();
