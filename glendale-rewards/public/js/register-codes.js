'use strict';
(async function () {
  const { html, raw, api } = window.GCW;
  const { locations } = await api('/admin/location-codes');
  document.getElementById('codes').innerHTML = String(html`${locations.map((l) => html`<section class="reg-code">
    <div class="reg-code-head"><b>REGISTER SETUP · STAFF ONLY</b></div>
    <div class="reg-code-qr">${raw(l.svg)}</div>
    <h2>📍 ${l.name}</h2>
    <p>${l.address}</p>
    <p class="small muted">Stick this near the register. Scan it once with the register's camera or scanner and the register will know it's at ${l.name}. Not for customers.</p>
  </section>`)}`);
  document.getElementById('printBtn').onclick = () => window.print();
})();
