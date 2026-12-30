import { $, api } from './lib.js';
api('about').then((a) => { $('#name').textContent = a.agency; document.title = a.agency; $('#ver').textContent = `Version ${a.version}`; }).catch((e) => { $('.say').textContent = e.message; });
$('form').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = e.target;
  try { const { roles } = await api('login', { username: f.username.value, password: f.password.value }); location.href = roles.includes('unit') ? '/signon' : roles.includes('dispatcher') ? '/dispatch' : '/admin'; } catch (x) { $('.say').textContent = x.message; f.password.select(); }
});
