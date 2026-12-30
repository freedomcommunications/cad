import { CALL_DETAILS } from './search-boxes.js';
import { $, h, api, fill, stamp, timesTable } from './lib.js';
const p = new URLSearchParams(location.search), main = $('main');
try {
  const [d, a] = await Promise.all([api(`calls/${p.get('id')}?as=${p.get('as') === 'unit' ? 'unit' : 'dispatcher'}`), api('about')]), c = d.call; document.title = `Call ${c.number}`;
  const kv = (k, v, w) => [h('dt', null, k), h(w ? 'dd.w' : 'dd', null, v || 'None')];
  fill(main, h('div.bar', null, h('button', { onclick: () => print() }, 'Print')), h('p', null, a.agency), h('h1', null, `Call ${c.number}`), h('br'),
    h('dl', null, kv('Type', c.type_label), kv('Priority', String(c.priority)), kv('Address', c.address, 1), kv('Address check', { yes: 'Verified', no: 'Not verified', override: `Unverified: ${c.unverified_reason}`, unchecked: 'Not checked' }[c.verified], 1), kv('Cross street', c.cross_street), kv('Map position', c.lat != null && `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`), kv('Caller', c.caller), kv('Phone', c.phone), CALL_DETAILS.filter(([k]) => c.details[k]).map(([k, l]) => kv(l, c.details[k], 1)), kv('Received', stamp(c.created_at)), kv('Closed', c.closed_at ? stamp(c.closed_at) : 'Still open'), kv('Entered by', c.created_by_name), kv('Disposition', c.disposition)),
    h('h2', null, 'Unit times'), d.units.length ? timesTable(d) : h('p', null, 'No units were assigned.'), h('h2', null, 'Timeline'),
    h('ul.log', null, d.log.map((l) => h('li', null, h('time', null, stamp(l.at)), h('b', null, l.callsign ?? ''), h('p', null, l.text, new Date(l.received_at) - new Date(l.at) > 5000 && ` (sent late, received ${stamp(l.received_at)})`), h('span', null, l.by ?? '')))), h('p', { style: { marginTop: '18px' } }, `Printed ${stamp(Date.now())}`));
  if (p.get('go')) { await document.fonts.ready; print(); }
} catch (e) { main.textContent = e.message; }
