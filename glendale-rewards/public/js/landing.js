'use strict';
(async function () {
  const { api, html, fmt, REWARD_ICON } = window.GCW;
  try {
    const p = await api('/public/program');
    document.getElementById('bonus').textContent = p.signupBonus ? p.signupBonus + ' bonus' : 'started';
    document.getElementById('addr').textContent = p.address || '';
    document.getElementById('phone').textContent = p.phone ? '· ' + p.phone : '';
    if (p.website) document.getElementById('website').href = p.website;
    document.getElementById('services').innerHTML = String(html`${p.services.map((s) => html`
      <div class="card reward-tile"><div class="cost"><div><b>+${s.points}</b><small>points</small></div></div>
      <div><h3>${s.name}</h3><div class="muted">${s.priceCents ? fmt.money(s.priceCents) : ''}</div></div></div>`)}`);
    document.getElementById('rewards').innerHTML = String(html`${p.rewards.map((r) => html`
      <div class="card reward-tile"><div class="cost"><div><b>${fmt.num(r.pointsCost)}</b><small>points</small></div></div>
      <div><h3>${REWARD_ICON[r.kind] || ''} ${r.name}</h3><div class="muted small">${r.description}</div></div></div>`)}`);
  } catch { /* landing still works without the dynamic sections */ }
})();
