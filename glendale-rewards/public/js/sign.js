'use strict';
(async function () {
  const { qr, url } = await window.GCW.api('/public/signup-qr').then((r) => ({ qr: r.svg, url: r.url }));
  document.getElementById('qr').innerHTML = qr; // server-generated SVG
  document.getElementById('url').textContent = url.replace(/^https?:\/\//, '');
  document.getElementById('printBtn').onclick = () => window.print();
})();
