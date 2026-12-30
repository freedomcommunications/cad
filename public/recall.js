import { $, h, api, fill, topbar, field, select, stamp, chip } from './lib.js';
const p = new URLSearchParams(location.search), as = p.get('as') === 'unit' ? 'unit' : 'dispatcher';
if (p.get('id')) location.replace(`/print?as=${as}&id=${p.get('id')}`);
const s = await api(`state?as=${as}`); topbar($('.top'), { agency: s.agency, me: s.me, here: as === 'unit' ? '/recall?as=unit' : '/recall' });
const f = { q: h('input', { type: 'search', placeholder: 'Number, address, caller, or anything in the notes' }), type: select({}, [['', 'Any'], ...s.types.map((t) => [t.code, t.label])]), unit: select({}, [['', 'Any'], ...s.units.map((u) => [u.callsign, u.callsign])]), from: h('input', { type: 'date' }), to: h('input', { type: 'date' }) };
$('.find').append(field('Search', f.q), field('Type', f.type), field('Unit', f.unit), field('From', f.from), field('To', f.to), h('button.main', null, 'Search'));
async function go() {
  const a = new URLSearchParams({ as }); for (const k of ['q', 'type', 'unit']) if (f[k].value) a.set(k, f[k].value);
  if (f.from.value) a.set('from', new Date(`${f.from.value}T00:00`).toISOString());
  if (f.to.value) { const d = new Date(`${f.to.value}T00:00`); d.setDate(d.getDate() + 1); a.set('to', d.toISOString()); }
  try {
    const r = await api(`calls?${a}`), open = (c) => window.open(`/print?as=${as}&id=${c.id}`, '_blank');
    fill($('#out'), r.length ? h('table', null, h('thead', null, h('tr', null, ['Number', 'Received', 'Type', 'Address', 'Units', 'Result'].map((x) => h('th', null, x)))), h('tbody', null, r.map((c) => h('tr.pick', { tabIndex: 0, onclick: () => open(c), onkeydown: (e) => e.key === 'Enter' && open(c) }, h('td', null, h('b', null, c.number)), h('td', null, stamp(c.created_at)), h('td', null, chip(c.type, s.types.find((t) => t.code === c.type)?.color ?? '#5b7083')), h('td', null, c.address), h('td', null, c.units ?? ''), h('td', null, c.status === 'closed' ? c.disposition || 'Closed' : h('b', null, 'Open')))))) : h('p.empty', null, 'No calls match. Try fewer words or a wider date range.'), r.length === 200 && h('p.empty', null, 'Showing the newest 200. Narrow the search to see older calls.'));
  } catch (e) { fill($('#out'), h('p.empty.bad', null, e.message)); }
}
$('.find').addEventListener('submit', (e) => { e.preventDefault(); go(); }); go();
