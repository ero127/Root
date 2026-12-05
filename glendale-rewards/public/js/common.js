'use strict';
// Shared helpers for every page. All dynamic text is escaped before it reaches the DOM.
(function () {
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
  const raw = (s) => new Raw(s);
  // Tagged template: html`<b>${name}</b>` escapes name; arrays are joined; raw() passes through.
  function html(strings, ...vals) {
    let out = strings[0];
    vals.forEach((v, i) => {
      if (v instanceof Raw) out += v.s;
      else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
      else out += esc(v);
      out += strings[i + 1];
    });
    return raw(out);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const opts = { method, headers: { 'X-Requested-With': 'GCWRewards' }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch('/api' + path, opts); } catch { throw new Error('Cannot reach the server. Check your connection.'); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith('/auth/')) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('Please sign in.'); }
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong.'); e.status = res.status; throw e; }
    return data;
  }

  function toast(msg, kind = '') {
    let box = document.getElementById('toasts');
    if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), kind === 'error' ? 5000 : 3200);
  }

  // Simple modal. fields: [{name,label,type,value,options,hint,required}]
  function modal({ title, body = '', fields = [], submitLabel = 'Save', danger = false, onSubmit, cancelLabel = 'Cancel', wide = false }) {
    return new Promise((resolve) => {
      const bd = document.createElement('div');
      bd.className = 'modal-backdrop';
      const fieldHtml = fields.map((f) => {
        const id = 'm_' + f.name;
        if (f.type === 'checkbox') return html`<div class="field"><label class="check"><input type="checkbox" id="${id}" name="${f.name}" ${raw(f.value ? 'checked' : '')}> <span>${f.label}</span></label></div>`;
        if (f.type === 'select') return html`<div class="field"><label for="${id}">${f.label}</label><select id="${id}" name="${f.name}">${f.options.map((o) => html`<option value="${o.value}" ${raw(String(o.value) === String(f.value) ? 'selected' : '')}>${o.label}</option>`)}</select>${f.hint ? html`<div class="hint">${f.hint}</div>` : ''}</div>`;
        if (f.type === 'textarea') return html`<div class="field"><label for="${id}">${f.label}</label><textarea id="${id}" name="${f.name}" rows="3">${f.value ?? ''}</textarea>${f.hint ? html`<div class="hint">${f.hint}</div>` : ''}</div>`;
        return html`<div class="field"><label for="${id}">${f.label}</label><input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${f.value ?? ''}" ${raw(f.required ? 'required' : '')} ${raw(f.attrs || '')}>${f.hint ? html`<div class="hint">${f.hint}</div>` : ''}</div>`;
      });
      bd.innerHTML = String(html`<form class="modal" ${raw(wide ? 'data-wide' : '')} role="dialog" aria-modal="true" aria-label="${title}">
        <h2>${title}</h2><div class="form-error hidden"></div>${body instanceof Raw ? body : html`${body ? html`<p class="muted">${body}</p>` : ''}`}${fieldHtml}
        <div class="actions"><button type="button" class="btn btn-ghost" data-cancel>${cancelLabel}</button>
        ${onSubmit !== null ? html`<button type="submit" class="btn ${raw(danger ? 'btn-danger' : 'btn-primary')}">${submitLabel}</button>` : ''}</div></form>`);
      document.body.appendChild(bd);
      const form = bd.querySelector('form');
      const err = form.querySelector('.form-error');
      const close = (v) => { bd.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onKey);
      bd.addEventListener('mousedown', (e) => { if (e.target === bd) close(null); });
      form.querySelector('[data-cancel]').onclick = () => close(null);
      const first = form.querySelector('input,select,textarea'); if (first) first.focus();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const values = {};
        fields.forEach((f) => { const el = form.elements[f.name]; values[f.name] = f.type === 'checkbox' ? el.checked : el.value; });
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true; err.classList.add('hidden');
        try { const out = onSubmit ? await onSubmit(values) : values; close(out ?? values); }
        catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); btn.disabled = false; }
      };
    });
  }

  const fmt = {
    date: (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'),
    dateTime: (ms) => (ms ? new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'),
    money: (c) => (c == null ? '' : '$' + (c / 100).toFixed(2)),
    num: (n) => Number(n || 0).toLocaleString(),
    pts: (n) => (n > 0 ? '+' : '') + Number(n).toLocaleString(),
    stamps: (n) => `${Number(n).toLocaleString()} stamp${Math.abs(n) === 1 ? '' : 's'}`,
    member: (m) => (m ? String(m).replace(/(\d{4})(\d{4})(\d{2})/, '$1 $2 $3') : ''),
    phone: (p) => (p && p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || ''),
    ago: (ms) => {
      if (!ms) return 'never';
      const m = Math.round((Date.now() - ms) / 60000);
      if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
      const h = Math.round(m / 60); if (h < 24) return h + ' hr ago';
      const d = Math.round(h / 24); return d === 1 ? 'yesterday' : d + ' days ago';
    },
  };
  const TX_LABEL = { earn: 'Wash', redeem: 'Reward', adjust: 'Adjustment', bonus: 'Bonus', legacy: 'Card transfer', expire: 'Expired' };
  const REWARD_ICON = { free_wash: '🚗', discount: '🏷️', service: '✨', other: '🎁' };

  async function logout() {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    location.href = '/login';
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-logout]');
    if (el) { e.preventDefault(); logout(); }
  });

  // Digital version of the paper punch card. card = stampCard from the API.
  // dates (optional): [{earnedAt, expiresAt}] oldest first, written in the stamped boxes like the paper card.
  function punchCard(card, dates = []) {
    if (!card) return raw('');
    const md = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit' });
    const left = Math.ceil(card.boxes / 2);
    const box = (i) => {
      const n = i + 1;
      if (n === card.boxes) return html`<div class="box free ${raw(card.freeReady ? 'ready' : '')}"><span class="n">${n}</span>${card.freeReady ? 'FREE ✓' : 'FREE'}</div>`;
      const stamped = n <= card.filled;
      const half = !stamped && n === card.filled + 1 && card.partial > 0;
      const d = stamped ? dates[i] : null;
      const tip = d ? `Earned ${fmt.date(d.earnedAt)}${d.expiresAt ? ' · expires ' + fmt.date(d.expiresAt) : ''}` : '';
      return html`<div class="box ${raw(stamped ? 'stamped' : half ? 'half' : '')}" ${raw(half ? `data-p="${Math.round(card.partial * 100)}"` : '')} title="${tip}"><span class="n">${n}</span>${d ? html`<span class="d">${md(d.earnedAt)}</span>` : ''}</div>`;
    };
    const boxes = Array.from({ length: card.boxes }, (_, i) => box(i));
    const label = 'for ' + card.rewardName.replace(/^Free\s+/i, '');
    return html`<div class="punch-card" aria-label="${card.filled} of ${card.boxes - 1} stamps">
      <div class="col-a">${boxes.slice(0, left)}</div><div class="band">${label}</div><div class="col-b">${boxes.slice(left)}</div></div>`;
  }
  // Apply partial-stamp widths after insertion (CSP blocks inline style attributes).
  function applyPartials(root) {
    root.querySelectorAll('.box.half[data-p]').forEach((el) => el.style.setProperty('--p', el.dataset.p + '%'));
  }

  window.GCW = { punchCard, applyPartials, esc, html, raw, api, toast, modal, fmt, TX_LABEL, REWARD_ICON, logout };
})();
