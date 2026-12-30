// The step between signing in and the CAD: which unit are you on today?
import { $, h, api, fill, store } from './lib.js';
const box = $('#pick'), err = h('p.say.bad', { role: 'alert' });
const go = async (unitId, to) => { try { await api('signon', { unitId }); store.set('unitState', null); location.href = to; } catch (e) { err.textContent = e.message; } };
const big = (onclick, ...kids) => h('button', { style: { padding: '16px', textAlign: 'left', fontSize: '17px' }, onclick }, kids);
try {
  const me = await api('whoami');
  if (!me.roles.includes('unit')) location.replace(me.roles.includes('dispatcher') ? '/dispatch' : '/admin');
  else {
    const s = await api('state?as=unit');
    fill(box, h('h1', { style: { fontSize: '24px' } }, 'Which unit are you on?'), h('p.soft', null, `Signed in as ${me.name}`),
      s.myUnits.length ? s.myUnits.map((u) => big(() => go(u.id, '/unit'), h('b', null, u.callsign), u.kind && ` ${u.kind}`, u.crew && h('div.soft', { style: { fontSize: '14px' } }, `On now: ${u.crew}`))) : h('p', null, "You haven't been approved for a unit yet. Ask an admin to add you."),
      me.roles.includes('dispatcher') && big(() => go(null, '/dispatch'), 'Dispatcher screen'), me.roles.includes('admin') && big(() => go(null, '/admin'), 'Admin'), err,
      h('div', null, h('button.plain', { onclick: async () => { await api('logout', {}); location.href = '/'; } }, 'Sign out')));
  }
} catch (e) { fill(box, h('p.bad', null, e.message), h('div', null, h('button', { onclick: () => location.reload() }, 'Try again'))); }
