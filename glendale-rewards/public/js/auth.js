'use strict';
(function () {
  const { api } = window.GCW;
  const err = document.getElementById('err');
  const showErr = (m) => { err.textContent = m; err.classList.remove('hidden'); err.scrollIntoView({ block: 'nearest' }); };
  const val = (id) => document.getElementById(id).value;
  const params = new URLSearchParams(location.search);
  const safeNext = () => { const n = params.get('next') || ''; return /^\/(app|staff|admin)(\/|$|\?)/.test(n) ? n : null; };
  const home = (u) => safeNext() || (u.role === 'customer' ? '/app' : u.role === 'cashier' ? '/staff' : '/admin');

  const login = document.getElementById('loginForm');
  if (login) {
    if (params.get('staff')) {
      document.getElementById('title').textContent = 'Employee sign in';
      document.getElementById('subtitle').textContent = 'Cashiers, managers and owners sign in here.';
      document.getElementById('joinLink').classList.add('hidden');
      document.getElementById('forgot').textContent = 'Forgot your password? Ask the owner to reset it.';
    }
    login.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = login.querySelector('button'); btn.disabled = true; err.classList.add('hidden');
      try {
        const { user } = await api('/auth/login', { method: 'POST', body: { email: val('email'), password: val('password') } });
        location.href = home(user);
      } catch (ex) { showErr(ex.message); btn.disabled = false; }
    });
  }

  const signup = document.getElementById('signupForm');
  if (signup) {
    api('/public/program').then((p) => {
      if (p.signupBonus) document.getElementById('bonusLine').textContent = `Get ${p.signupBonus} free stamp${p.signupBonus === 1 ? '' : 's'} when you sign up.`;
    }).catch(() => {});
    signup.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = signup.querySelector('button'); btn.disabled = true; err.classList.add('hidden');
      try {
        await api('/auth/signup', { method: 'POST', body: {
          firstName: val('firstName'), lastName: val('lastName'), email: val('email'), phone: val('phone'), password: val('password'),
          marketingOptIn: document.getElementById('marketingOptIn').checked, agree: document.getElementById('agree').checked,
        } });
        location.href = '/app?welcome=1';
      } catch (ex) { showErr(ex.message); btn.disabled = false; }
    });
  }
})();
