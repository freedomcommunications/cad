import { $, h, api, fill, stamp, store, live, topbar, chip, time, since, askFields, logList, timesTable, commandLine, dialog, field, select } from './lib.js';
import { createMap } from './map.js';
import { addressBox } from './address.js';
let s, sel = null, picked = new Set(), map, detail, skew = 0;
const status = (c) => s.statuses.find((x) => x.code === c);
const say = (t, ok) => { const o = $('.cmd .say'); o.textContent = t; o.style.color = ok ? '' : '#8c1208'; };

async function run(input) {
  try {
    const r = await api('command', { as: 'dispatcher', callId: sel, today: new Date().toLocaleDateString('en-CA'), ...input }); say(r.message, r.ok);
    if (r.ok) { picked.clear(); filled = null; if (r.openCall) sel = r.openCall; if (r.search) await showSearch(r.search); else if (r.openCall && shown === r.openCall) closeWin(); if (r.printCall) printCall(r.printCall); await refresh(); if (r.openCall) map?.go(s.calls.find((c) => c.id === sel)); }
    if (!r.ok && !$('dialog[open]')) { if (r.needAddress) newCall(r.needAddress); else if (r.fixAddress) fixAddress(r.fixAddress); }
    return r.ok;
  } catch (e) { say(e.message, false); return false; }
}
function printCall(id) { if (!window.open(`/print?id=${id}&go=1`, '_blank')) say('The browser blocked the print window. Allow pop-ups for this page, or use the Print button.', false); }

// ---------- the message window: searches and recalled calls show here, on top of the screen, so the call being worked isn't disturbed ----------
let win = null, shown = null, results = null;            // shown: the call in the window; results: the list to go back to
function openWin(title, ...body) {
  if (!win) {
    const at = store.get('win', {});
    win = h('section.win', { role: 'region', 'aria-label': 'Message window', style: { left: `${Math.max(0, Math.min(at.x ?? innerWidth - 650, innerWidth - 200))}px`, top: `${Math.max(0, Math.min(at.y ?? 90, innerHeight - 120))}px`, ...(at.w && { width: `${at.w}px`, height: `${at.h}px` }) } }, h('div.head.bar'), h('div.body'));
    document.body.append(win);
    const bar = $('.bar', win); let from = null;
    bar.addEventListener('pointerdown', (e) => { if (e.target.closest('button,a')) return; from = [e.clientX - win.offsetLeft, e.clientY - win.offsetTop]; bar.setPointerCapture(e.pointerId); });
    bar.addEventListener('pointermove', (e) => { if (!from) return; win.style.left = `${Math.max(0, Math.min(e.clientX - from[0], innerWidth - 120))}px`; win.style.top = `${Math.max(0, Math.min(e.clientY - from[1], innerHeight - 60))}px`; });
    bar.addEventListener('pointerup', () => { from = null; });
  }
  fill($('.bar', win), h('h2.grow', null, title), h('button.plain', { onclick: closeWin, title: 'Esc' }, 'Close'));
  fill($('.body', win), body);
}
function closeWin() { if (!win) return; store.set('win', { x: win.offsetLeft, y: win.offsetTop, w: win.offsetWidth, h: win.offsetHeight }); win.remove(); win = shown = results = null; $('#line').focus(); }

async function showCall(id, again) {
  let d; try { d = await api(`calls/${id}?as=dispatcher`); } catch (e) { if (!again) openWin('Call', h('p.empty.bad', null, e.message)); return; }
  if (again && (!win || shown !== id)) return;
  shown = id; const back = results;
  openWin('Message', back && h('button.plain', { style: { padding: '8px 12px' }, onclick: () => { shown = null; openWin(back.title, back.body); } }, 'Back to results'), callView(d));
}
const us = (d) => { const [y, m, n] = d.split('-').map(Number); return `${m}/${n}/${y}`; };
function titleOf(w) {
  const when = w.from && w.to ? (w.from === w.to ? `on ${us(w.from)}` : `from ${us(w.from)} to ${us(w.to)}`) : w.from ? `since ${us(w.from)}` : w.to ? `up to ${us(w.to)}` : '';
  return ['Calls', w.address && `at ${w.address}`, w.unit && `for ${w.unit.toUpperCase()}`, when].filter(Boolean).join(' ');
}
/** The search window. IHQ and UHQ open it already filled in; the boxes let you narrow it down from there. */
async function showSearch(want, typing) {
  if (want.callId) { results = null; return showCall(want.callId); }
  const box = (k, p) => h('input', { value: want[k] ?? '', autocomplete: 'off', ...p }), f = { address: box('address', { type: 'search', placeholder: '12 Oak St' }), unit: box('unit', { placeholder: 'EMA1' }), from: box('from', { type: 'date' }), to: box('to', { type: 'date' }) }, out = h('div');
  f.unit.setAttribute('list', 'unitnames');
  const go = async () => {
    const w = Object.fromEntries(Object.entries(f).map(([k, e]) => [k, e.value.trim()]));
    if (w.from && w.to && w.from > w.to) return fill(out, h('p.empty.bad', { role: 'status' }, 'The From date is after the To date.'));
    results = { title: titleOf(w), body }; shown = null; openWin(results.title, body); await listCalls(out, w);
  };
  const body = h('div', null, h('form.find', { onsubmit: (e) => { e.preventDefault(); go(); } }, h('datalist', { id: 'unitnames' }, s.units.map((u) => h('option', { value: u.callsign }))), field('Address', f.address), field('Unit', f.unit), field('From', f.from), field('To', f.to), h('button.main', null, 'Search')), out);
  const done = go(); if (typing) f.address.focus(); await done;
}
const findForm = () => showSearch({}, true);
async function listCalls(out, want) {
  const a = new URLSearchParams({ as: 'dispatcher' }); if (want.address) a.set('address', want.address); if (want.unit) a.set('unit', want.unit.toUpperCase());
  if (want.from) a.set('from', new Date(`${want.from}T00:00`).toISOString()); if (want.to) { const d = new Date(`${want.to}T00:00`); d.setDate(d.getDate() + 1); a.set('to', d.toISOString()); }
  try {
    const r = await api(`calls?${a}`);
    fill(out, h('p.empty', { style: { padding: '8px 12px' }, role: 'status' }, r.length === 200 ? 'Showing the newest 200. Narrow the dates to see the rest.' : r.length === 1 ? '1 call' : r.length ? `${r.length} calls, newest first` : 'No calls match. Try just the street name, or wider dates.'),
      r.length > 0 && h('table', null, h('tbody', null, r.map((c) => h('tr.pick', { tabIndex: 0, onclick: () => showCall(c.id), onkeydown: (e) => e.key === 'Enter' && showCall(c.id) },
        h('td', null, h('b', null, c.number), h('div.soft', null, stamp(c.created_at))), h('td', null, h('div', null, c.address), h('div.soft', null, `${c.type_label}${c.units ? `, ${c.units}` : ''}`)), h('td', null, c.status === 'closed' ? c.disposition || 'Closed' : h('b', null, 'Open')))))));
  } catch (e) { fill(out, h('p.empty.bad', null, e.message)); }
}
async function press(cmd) {
  const args = {}, uf = cmd.fields.find((f) => f.type === 'units' || f.type === 'unit'), cf = cmd.fields.find((f) => f.type === 'call' || f.type === 'target');
  if (cf && sel) args[cf.key] = s.calls.find((c) => c.id === sel)?.number ?? detail?.call.number;
  else if (cf?.type === 'target' && picked.size === 1) args[cf.key] = [...picked][0];
  const each = uf?.type === 'unit' && picked.size > 1 ? [...picked] : null;
  if (uf && picked.size) args[uf.key] = uf.type === 'units' ? [...picked] : [...picked][0];
  const a = await askFields(cmd, s, args); if (!a) return;
  if (!each) return run({ code: cmd.code, args: a });
  const done = []; for (const u of each) { if (!(await run({ code: cmd.code, args: { ...a, [uf.key]: u } }))) { if (done.length) say(`${done.join(', ')} done. ${$('.cmd .say').textContent}`, false); return; } done.push(u); }
  say(`${done.join(', ')} ${cmd.label.toLowerCase()}`, true);
}
// Double-click a call and the dispatch command is typed for you: "D .12 EMA1". Enter sends it.
// Units picked on the board are included, and picking more keeps the line up to date until you edit it yourself.
let filled = null, last = {};
function fillLine(id) {
  const cmd = s.commands.find((x) => x.actions.some((a) => a.do === 'assign')), c = s.calls.find((x) => x.id === id), input = $('#line'); if (!cmd || !c) return;
  filled = { id, text: `${cmd.code} .${c.short} ${s.units.filter((u) => picked.has(u.callsign)).map((u) => u.callsign).join(' ')}` };
  input.value = filled.text; input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
function pick(id, now = Date.now()) {
  const twice = last.id === id && now - last.at < 450; last = { id, at: now };
  if (twice) { if (sel !== id) { sel = id; draw(); loadDetail(); } fillLine(id); return; }
  sel = sel === id ? null : id; draw(); loadDetail(); map?.go(s.calls.find((c) => c.id === sel)); }

function draw() {
  const now = Date.now() + skew;
  const callTable = (calls, empty, waiting) => (calls.length ? h('table', null, h('thead', null, h('tr', null, ['No.', 'Pri', 'Type', 'Address', waiting ? '' : 'Units', 'Age'].map((x) => h('th', null, x)))), h('tbody', null, calls.map((c) => {
    const t = s.types.find((x) => x.code === c.type);
    return h(`tr.pick${c.id === sel ? '.on' : ''}${waiting && !c.reopened ? '.wait' : ''}`, { tabIndex: 0, onclick: () => pick(c.id), onkeydown: (e) => e.key === 'Enter' && pick(c.id) }, h('td', null, h('b', null, c.short)), h('td', null, c.priority), h('td', null, chip(c.type, t.color)), h('td', null, c.address), h('td', null, c.reopened && h('span.reopened', null, 'Reopened'), c.verified === 'no' && h('span.tag.no', null, 'Not verified'), waiting ? !c.reopened && c.worked && h('span.bad', null, 'Units cleared') : ` ${c.units.map((id) => s.units.find((u) => u.id === id)?.callsign).join(' ')}`), h('td', null, since(c.created_at, now)));
  }))) : h('p.empty', null, empty));
  const pending = s.calls.filter((c) => !c.units.length).sort((a, b) => a.reopened - b.reopened), again = pending.filter((c) => c.reopened).length, active = s.calls.filter((c) => c.units.length);
  fill($('#pending'), h('div.head', null, h('h2', null, 'Pending calls'), h('span.soft', null, `${pending.length - again} waiting${again ? `, ${again} reopened` : ''}`), h('span.grow'), h('button', { onclick: findForm }, 'Find a call'), h('button.main', { onclick: () => newCall(), title: 'F2' }, 'New call')), callTable(pending, 'Nothing waiting. Press F2 or type NC to start a call.', true));
  fill($('#active'), h('div.head', null, h('h2', null, 'Active calls'), h('span.soft', null, active.length)), callTable(active, 'No units are on calls.', false));
  fill($('#units'), h('div.head', null, h('h2', null, 'Units'), h('span.soft', null, `${s.units.filter((u) => status(u.status).available).length} available`)),
    s.units.length ? h('table', null, h('thead', null, h('tr', null, ['Unit', 'Status', 'For', 'Call', 'Signed on'].map((x) => h('th', null, x)))), h('tbody', null, s.units.map((u) => {
      const c = s.calls.find((x) => x.units.includes(u.id)), st = status(u.status), t = () => { picked.has(u.callsign) ? picked.delete(u.callsign) : picked.add(u.callsign); draw(); if (filled && $('#line').value === filled.text) fillLine(filled.id); };
      return h(`tr.pick${picked.has(u.callsign) ? '.on' : ''}`, { tabIndex: 0, 'aria-selected': picked.has(u.callsign), onclick: t, onkeydown: (e) => e.key === 'Enter' && t() }, h('td', null, h('b', null, u.callsign)), h('td', null, chip(st.label, st.color)), h('td', null, since(u.status_at, now)), h('td', null, c ? c.short : ''), h('td.soft', null, u.crew ?? ''));
    }))) : h('p.empty', null, 'No units yet. An admin can add them under Admin, Units.'));
  fill($('.acts'), s.commands.filter((c) => c.button).map((c) => h('button', { type: 'button', style: { borderLeftColor: c.color }, title: c.format, onclick: () => press(c) }, c.label)));
}
const addressTag = (c) => (c.verified === 'unchecked' ? null : h('div.row', null, c.verified === 'yes' ? h('span.soft', null, 'Address verified') : c.verified === 'override' ? [h('span.tag.warn', null, 'Unverified'), c.unverified_reason] : h('span.tag.no', null, 'Address not verified'), c.status !== 'closed' && h('button', { onclick: () => fixAddress(c.id) }, c.verified === 'no' ? 'Fix or unverify' : 'Change address')));
/** Correct a call's address, or let it through unverified with a reason. */
function fixAddress(id) {
  const c = s.calls.find((x) => x.id === id), adr = s.commands.find((x) => x.actions.some((a) => a.do === 'set_field' && a.field === 'address')), uv = s.commands.find((x) => x.actions.some((a) => a.do === 'unverify')); if (!c || $('dialog[open]')) return;
  const box = addressBox({ value: c.address, strict: s.map.checking }), err = h('p.say.bad', { role: 'alert' }), key = (m, t) => m.fields.find((f) => f.type === t).key;
  const d = dialog(`Address for call ${c.short}`, h('form.stack', { onsubmit: async (e) => {
    e.preventDefault(); const v = await box.value(); if (!v) { err.textContent = 'Pick a match, fix the address, or unverify it with a reason.'; return; }
    let good = true; if (!v.unverify || v.address !== c.address) good = adr && await run({ code: adr.code, args: { [key(adr, 'call')]: c.number, address: v.address, pick: v.pick } });
    if (good && v.unverify) good = uv && await run({ code: uv.code, args: { [key(uv, 'call')]: c.number, reason: v.unverify, note: v.unverify } });
    if (good) d.close(); else err.textContent = $('.cmd .say').textContent;
  } }, box.el, err, h('div', null, h('button.main', null, 'Save address')))); box.input.focus();
}
/** One call: details, times and notes. Used by both the middle panel and the message window. */
function callView(d) {
  const c = d.call, reopen = s.commands.find((x) => x.actions.length === 1 && x.actions[0].do === 'reopen_call' && x.fields.length === 1);
  return [h('div.head', null, h('h2.grow', null, `Call ${c.number}`), c.status !== 'closed' && c.reopened && h('span.reopened', null, 'Reopened'), c.status === 'closed' && [h('span.soft', null, 'Closed'), reopen && h('button', { onclick: () => run({ code: reopen.code, args: { [reopen.fields[0].key]: c.number } }) }, 'Reopen')], h('a.btn', { href: `/print?id=${c.id}&go=1`, target: '_blank' }, 'Print')),
    h('div.stack', { style: { padding: '12px' } }, h('div.addr', null, c.address), addressTag(c), c.cross_street && h('div', null, `Cross street: ${c.cross_street}`), h('div.row', null, chip(c.type_label, s.types.find((t) => t.code === c.type)?.color ?? '#5b7083'), `Priority ${c.priority}`, h('span.soft', null, `Received ${new Date(c.created_at).toDateString() === new Date().toDateString() ? time(c.created_at) : stamp(c.created_at)}`)),
      (c.caller || c.phone) && h('div', null, 'Caller: ', [c.caller, c.phone].filter(Boolean).join(', ')), c.disposition && h('div', null, `Disposition: ${c.disposition}`), c.status !== 'closed' && c.verified !== 'no' && c.lat == null && h('span.soft', null, 'Not on the map yet.')),
    d.units.length ? h('div', { style: { overflowX: 'auto' } }, timesTable(d)) : null, logList(d.log)];
}
async function loadDetail() {
  const id = sel, box = $('#detail');
  if (!id) { detail = null; return fill(box, h('p.empty', null, 'Select a call to see its timeline. Double-click one to start a dispatch command for it.')); }
  try { const d = await api(`calls/${id}?as=dispatcher`); if (id !== sel) return; detail = d; } catch (e) { if (!detail) fill(box, h('p.empty.bad', null, e.message)); return; }
  fill(box, callView(detail));
}
function newCall(fill_ = {}) {
  if ($('dialog[open]')) return;
  let at = null, mark = null, found = null;
  const f = { type: select({ required: true }, [['', 'Choose a type'], ...s.types.filter((t) => t.active).map((t) => [t.code, `${t.code}  ${t.label}`])]), priority: select({}, [['', 'Usual for this type'], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, n])]), cross_street: h('input', { autocomplete: 'off' }), caller: h('input', { autocomplete: 'off' }), phone: h('input', { type: 'tel', autocomplete: 'off' }), notes: h('textarea', { rows: 4 }) };
  if (fill_.type) f.type.value = fill_.type; if (fill_.notes) f.notes.value = fill_.notes;
  const address = addressBox({ value: fill_.address ?? '', strict: s.map.checking, onMatch: (m) => { at = null; mark?.remove(); mark = mm?.marker([m.lon, m.lat]); mm?.go({ lon: m.lon, lat: m.lat }); found = m; } });
  const err = h('p.say.bad', { role: 'alert' }), mapBox = h('div.map', { style: { height: '100%', minHeight: '300px' } });
  const d = dialog('New call', h('form', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: '16px' }, onsubmit: async (e) => {
    e.preventDefault(); const args = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]).filter(([, v]) => v)); const a = await address.value(); if (!a) { err.textContent = 'The address has to verify before this call can be sent. Pick a match, or unverify it with a reason.'; return; } Object.assign(args, a); if (at) [args.lon, args.lat] = at;
    if (await run({ code: 'NC', args })) { $('#line').value = ''; d.close(); } else err.textContent = $('.cmd .say').textContent;
  } }, h('div.stack', null, h('div.two', null, field('Incident type', f.type), field('Priority', f.priority)), address.el, field('Cross street', f.cross_street), h('div.two', null, field('Caller', f.caller), field('Phone', f.phone)), field('Notes', f.notes), err, h('div', null, h('button.main', null, 'Create call'))),
    h('div.stack', { style: { gridTemplateRows: 'auto 1fr' } }, h('p.soft', null, 'Click the map to mark where it is.'), mapBox)), { wide: true, onclose: () => mm?.map.remove() });
  let mm; const view = map && { ...s.map, center: map.map.getCenter().toArray(), zoom: map.map.getZoom() };
  createMap(mapBox, { info: view ?? s.map }).then((x) => { mm = x; x.draw((p) => { at = p; mark?.remove(); mark = x.marker(p); }); if (found) { mark = x.marker([found.lon, found.lat]); x.go(found); } });
  (fill_.type ? address.input : f.type).focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && win && !$('dialog[open]')) closeWin(); if (e.key === 'F2' && s) { e.preventDefault(); newCall(); } });

async function refresh() {
  const first = !s; s = await api('state?as=dispatcher'); skew = s.now - Date.now();
  picked = new Set([...picked].filter((c) => s.units.some((u) => u.callsign === c)));
  if (first) {
    topbar($('.top'), { agency: s.agency, me: s.me, here: '/dispatch', extra: h('b.bad', { id: 'link', hidden: true, role: 'alert' }, 'No connection to the server. What you see may be out of date.') });
    commandLine($('.cmd'), { run: (line) => run({ line }), commands: () => s.commands });
    createMap($('#map'), { info: s.map, onCall: (c) => { if (sel !== c.id) pick(c.id); }, onUnit: (u) => { picked.add(u.callsign); draw(); } }).then((m) => { map = m; m.sync(); m.show(s); }).catch((e) => fill($('#map'), h('p.empty', null, `The map can't be shown on this computer: ${e.message}`)));
  } else if (map && (s.map.itemsVersion !== mapV || verOf(s.map) !== baseV)) map.sync();
  mapV = s.map.itemsVersion; baseV = verOf(s.map);
  draw(); map?.show(s); await loadDetail(); if (win && shown) await showCall(shown, true);
}
let mapV, baseV; const verOf = (m) => `${m.basemap?.version} ${m.satellite?.version}`;
live(refresh, (up) => { const l = $('#link'); if (l) l.hidden = up; });
setInterval(() => s && !$('dialog[open]') && draw(), 30000);
