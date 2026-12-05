'use strict';
(async function () {
  const { api, html, fmt, REWARD_ICON, punchCard, applyPartials } = window.GCW;
  const $ = (id) => document.getElementById(id);
  try {
    const p = await api('/public/program');
    if (p.signupBonus) $('bonus').textContent = ` + ${p.signupBonus} free stamp${p.signupBonus === 1 ? '' : 's'}`;
    if (p.website) $('website').href = p.website;
    if (p.stampCard) {
      $('demoCard').innerHTML = String(punchCard({ ...p.stampCard, filled: 4, partial: 0, freeReady: 0 }));
      applyPartials($('demoCard'));
    }
    $('services').innerHTML = String(html`${p.services.map((s) => html`
      <div class="card reward-tile"><div class="cost"><div><b>+1</b><small>stamp</small></div></div>
      <div><h3>${s.name}</h3>${s.priceCents ? html`<div class="muted small">${fmt.money(s.priceCents)}</div>` : ''}</div></div>`)}`);
    $('rewards').innerHTML = String(html`${p.rewards.map((r) => html`
      <div class="card reward-tile"><div class="cost"><div><b>${fmt.num(r.pointsCost)}</b><small>stamp${r.pointsCost === 1 ? '' : 's'}</small></div></div>
      <div><h3>${REWARD_ICON[r.kind] || ''} ${r.name}</h3><div class="muted small">${r.description}</div></div></div>`)}`);
    $('locations').innerHTML = String(html`${p.locations.map((l) => html`
      <div class="card loc"><div class="pin">📍</div><div><h3>${l.name}</h3><div>${l.address}</div>
      ${l.phone ? html`<a href="tel:${l.phone.replace(/[^0-9+]/g, '')}">${l.phone}</a>` : ''}</div></div>`)}`);
    $('footLocs').textContent = p.locations.map((l) => l.address + (l.phone ? ' · ' + l.phone : '')).join('  |  ');
  } catch { /* the static parts of the page still work */ }
})();
