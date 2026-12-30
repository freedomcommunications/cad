import { $, h, api, fill, stamp, store, live, topbar, chip, time, since, askFields, logList, timesTable, commandLine, dialog, field, select } from './lib.js';
import { createMap } from './map.js';
import { CALL_DETAILS, LABELS } from './search-boxes.js';
import { addressBox } from './address.js';
import { boxUnits, boxText, skippedText } from './boxes.js';
let cmdLine, s, sel = null, picked = new Set(), map, detail, skew = 0;
const status = (c) => s.statuses.find((x) => x.code === c);
const say = (t, ok) => { const o = $('.cmd .say'); o.textContent = t; o.style.color = ok ? '' : '#8c1208'; };

async function run(input) {
  // "D .12" with no units: put the box's units on the line, to be checked and sent with a second Enter.
  const bare = input.line && /^\s*([^\s.]+)[\s.]+(\d{1,6})\s*$/.exec(input.line), dc = bare && sender();
  if (dc && [dc.code, ...dc.aliases].includes(bare[1].toUpperCase())) { const c = s.calls.find((x) => x.short === Number(bare[2])), b = boxUnits(c, s); if (b && !b.units.length && !picked.size) { say(boxText(b), false); return false; } if (b?.units.length && (!picked.size || boxed)) { if (sel !== c.id) { sel = c.id; loadDetail(); } fillLine(c.id); draw(); return 'keep'; } }
  try {
    const r = await api('command', { as: 'dispatcher', callId: sel, today: new Date().toLocaleDateString('en-CA'), ...input }); say(r.message, r.ok);
    if (r.ok) { picked.clear(); filled = boxed = null; if (r.openCall) sel = r.openCall; if (r.search) await showSearch(r.search); else if (r.openCall && shown === r.openCall) closeWin(); if (r.printCall) printCall(r.printCall); await refresh(); if (r.openCall) map?.go(s.calls.find((c) => c.id === sel)); }
    if (r.ok && r.fixAddress && !$('dialog[open]')) fixAddress(r.fixAddress, r.address);
    if (!r.ok && !$('dialog[open]')) { if (r.needAddress && !entry) newCall(r.needAddress); else if (r.fixAddress) fixAddress(r.fixAddress, r.address); }
    return r.ok;
  } catch (e) { say(e.message, false); return false; }
}
function printCall(id) { if (!window.open(`/print?id=${id}&go=1`, '_blank')) say('The browser blocked the print window. Allow pop-ups for this page, or use the Print button.', false); }

// ---------- the message window: searches and recalled calls show here, on top of the screen, so the call being worked isn't disturbed ----------
let win = null, shown = null, results = null;            // shown: the call in the window; results: the list to go back to
/** A window that floats over the screen. Drag it by its title, resize it from the corner; it remembers where you put it. */
function floating(cls, name, key, at) {
  at = { ...at, ...store.get(key, {}) };
  const w = h(`section.win${cls}`, { role: 'region', 'aria-label': name, style: { left: `${Math.max(0, Math.min(at.x, innerWidth - 200))}px`, top: `${Math.max(0, Math.min(at.y, innerHeight - 120))}px`, ...(at.w && { width: `${Math.min(at.w, innerWidth)}px`, height: `${Math.min(at.h, innerHeight)}px` }) } }, h('div.head.bar'), h('div.body')), bar = $('.bar', w); let from = null;
  document.body.append(w);
  bar.addEventListener('pointerdown', (e) => { if (e.target.closest('button,a')) return; from = [e.clientX - w.offsetLeft, e.clientY - w.offsetTop]; bar.setPointerCapture(e.pointerId); });
  bar.addEventListener('pointermove', (e) => { if (!from) return; w.style.left = `${Math.max(0, Math.min(e.clientX - from[0], innerWidth - 120))}px`; w.style.top = `${Math.max(0, Math.min(e.clientY - from[1], innerHeight - 60))}px`; });
  bar.addEventListener('pointerup', () => { from = null; });
  w.addEventListener('pointerdown', () => document.querySelectorAll('.win').forEach((x) => { x.style.zIndex = x === w ? 21 : 20; }));
  w.shut = () => { store.set(key, { x: w.offsetLeft, y: w.offsetTop, w: w.offsetWidth, h: w.offsetHeight }); w.remove(); };
  return w;
}
function openWin(title, ...body) {
  win ??= floating('', 'Message window', 'win', { x: innerWidth - 650, y: 90 });
  fill($('.bar', win), h('h2.grow', null, title), h('button.plain', { onclick: closeWin, title: 'Esc' }, 'Close'));
  fill($('.body', win), body);
}
function closeWin() { if (!win) return; win.shut(); win = shown = results = null; $('#line').focus(); }

async function showCall(id, again) {
  let d; try { d = await api(`calls/${id}?as=dispatcher`); } catch (e) { if (!again) openWin('Call', h('p.empty.bad', null, e.message)); return; }
  if (again && (!win || shown !== id)) return;
  shown = id; const back = results;
  openWin('Message', back && h('button.plain', { style: { padding: '8px 12px' }, onclick: () => { shown = null; openWin(back.title, back.body); } }, 'Back to results'), callView(d));
}
const us = (d) => { const [y, m, n] = d.split('-').map(Number); return `${m}/${n}/${y}`; };
function titleOf(w) {
  const when = w.from && w.to ? (w.from === w.to ? `on ${us(w.from)}` : `from ${us(w.from)} to ${us(w.to)}`) : w.from ? `since ${us(w.from)}` : w.to ? `up to ${us(w.to)}` : '';
  const more = Object.keys(LABELS).filter((k) => w[k] && !['address', 'unit', 'from', 'to'].includes(k)).map((k) => `${LABELS[k].toLowerCase()} ${w[k]}`).join(', ');
  return [['Calls', w.address && `at ${w.address}`, w.unit && `for ${w.unit.toUpperCase()}`, when].filter(Boolean).join(' '), more].filter(Boolean).join(', ');
}
/** The search window. IHQ and UHQ open it already filled in; the boxes let you narrow it down from there. */
async function showSearch(want, typing) {
  if (want.callId) { results = null; return showCall(want.callId); }
  const box = (k, p) => h('input', { value: want[k] ?? '', autocomplete: 'off', ...p }), f = { address: box('address', { type: 'search', placeholder: '12 Oak St' }), unit: box('unit', { placeholder: 'EMA1' }), from: box('from', { type: 'date' }), to: box('to', { type: 'date' }) }, out = h('div'), more = Object.keys(LABELS).filter((k) => want[k] && !f[k]); for (const k of more) f[k] = box(k);
  f.unit.setAttribute('list', 'unitnames');
  const go = async () => {
    const w = Object.fromEntries(Object.entries(f).map(([k, e]) => [k, e.value.trim()]));
    if (w.from && w.to && w.from > w.to) return fill(out, h('p.empty.bad', { role: 'status' }, 'The From date is after the To date.'));
    results = { title: titleOf(w), body }; shown = null; openWin(results.title, body); await listCalls(out, w);
  };
  const body = h('div', null, h('form.find', { onsubmit: (e) => { e.preventDefault(); go(); } }, h('datalist', { id: 'unitnames' }, s.units.map((u) => h('option', { value: u.callsign }))), field('Address', f.address), field('Unit', f.unit), field('From', f.from), field('To', f.to), more.map((k) => field(LABELS[k], f[k])), h('button.main', null, 'Search')), out);
  const done = go(); if (typing) f.address.focus(); await done;
}
const findForm = () => showSearch({}, true);
async function listCalls(out, want) {
  const a = new URLSearchParams({ as: 'dispatcher' }); for (const k of Object.keys(LABELS)) if (want[k] && k !== 'from' && k !== 'to') a.set(k, want[k]);
  if (want.from) a.set('from', new Date(`${want.from}T00:00`).toISOString()); if (want.to) { const d = new Date(`${want.to}T00:00`); d.setDate(d.getDate() + 1); a.set('to', d.toISOString()); }
  try {
    const r = await api(`calls?${a}`);
    fill(out, h('p.empty', { style: { padding: '8px 12px' }, role: 'status' }, r.length === 200 ? 'Showing the newest 200. Narrow the dates to see the rest.' : r.length === 1 ? '1 call' : r.length ? `${r.length} calls, newest first` : 'No calls match. Try just the street name, or wider dates.'),
      r.length > 0 && h('table', null, h('tbody', null, r.map((c) => h('tr.pick', { tabIndex: 0, onclick: () => showCall(c.id), onkeydown: (e) => e.key === 'Enter' && showCall(c.id) },
        h('td', null, h('b', null, c.number), h('div.soft', null, stamp(c.created_at))), h('td', null, h('div', null, c.address), h('div.soft', null, `${c.type_label}${c.units ? `, ${c.units}` : ''}`)), h('td', null, c.status === 'closed' ? c.disposition || 'Closed' : h('b', null, 'Open')))))));
  } catch (e) { fill(out, h('p.empty.bad', null, e.message)); }
}
async function press(cmd) {
  // The Dispatch button uses the call's box when you haven't picked units yourself.
  if (cmd === sender() && sel && (!picked.size || (boxed && boxed !== sel))) { const c = s.calls.find((x) => x.id === sel); if (boxed) { picked.clear(); boxed = null; } if (boxUnits(c, s)?.units.length) { fillLine(sel); draw(); return; } }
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
// Double-click a call and it opens in the message window, with the dispatch command typed for you: "D .12 EMA1". Enter sends it.
// Units picked on the board are included, and picking more keeps the line up to date until you edit it yourself.
// A call inside a box gets that box's units picked for you, unless you already picked some by hand.
let filled = null, last = {}, boxed = null;             // boxed: the call whose box picked the units
const sender = () => s.commands.find((x) => x.actions.some((a) => a.do === 'assign'));
function fillLine(id, again) {
  const cmd = sender(), c = s.calls.find((x) => x.id === id), input = $('#line'); if (!cmd || !c) return;
  if (!again) {
    cmdLine.close(); if (boxed) { picked.clear(); boxed = null; }
    const b = boxUnits(c, s);
    if (b && !picked.size) { b.units.forEach((u) => picked.add(u)); if (b.units.length) boxed = id; say(`${boxText(b)}${b.units.length ? ' Press Enter to send.' : ''}`, !b.skipped.length); }
    else if (b) say(`Using the units you picked, not ${b.name}.`, true);
    else if (c.unplaced && !picked.size) say("This call isn't on the map, so boxes drawn on the map can't be checked for it.", true);
    else say('', true);                                  // never leave the last call's box message up
  }
  filled = { id, text: `${cmd.code} .${c.short} ${s.units.filter((u) => picked.has(u.callsign)).map((u) => u.callsign).join(' ')}` };
  input.value = filled.text; input.dispatchEvent(new Event('input')); if (again === 'quiet') return; input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
function pick(id, now = Date.now()) {
  const twice = last.id === id && now - last.at < 450; last = { id, at: now };
  if (twice) { if (sel !== id) { sel = id; draw(); loadDetail(); } results = null; fillLine(id); draw(); showCall(id); return; }
  sel = sel === id ? null : id; draw(); loadDetail(); map?.go(s.calls.find((c) => c.id === sel)); }

function draw() {
  const now = Date.now() + skew;
  const callTable = (calls, empty, waiting) => (calls.length ? h('table', null, h('thead', null, h('tr', null, ['No.', 'Pri', 'Type', 'Address', waiting ? '' : 'Units', 'Age'].map((x) => h('th', null, x)))), h('tbody', null, calls.map((c) => {
    const t = s.types.find((x) => x.code === c.type);
    return h(`tr.pick${c.id === sel ? '.on' : ''}${waiting && !c.reopened ? '.wait' : ''}`, { tabIndex: 0, onclick: () => pick(c.id), onkeydown: (e) => e.key === 'Enter' && pick(c.id) }, h('td', null, h('b', null, c.short)), h('td', null, c.priority), h('td', null, chip(c.type, t.color)), h('td', null, c.address), h('td', null, c.reopened && h('span.reopened', null, 'Reopened'), c.verified === 'no' && h('span.tag.no', null, 'Not verified'), waiting ? !c.reopened && c.worked && h('span.bad', null, 'Preempted') : ` ${c.units.map((id) => s.units.find((u) => u.id === id)?.callsign).join(' ')}`), h('td', null, since(c.created_at, now)));
  }))) : h('p.empty', null, empty));
  const pending = s.calls.filter((c) => !c.units.length).sort((a, b) => a.reopened - b.reopened), again = pending.filter((c) => c.reopened).length, active = s.calls.filter((c) => c.units.length);
  fill($('#pending'), h('div.head', null, h('h2', null, 'Pending dispatch'), h('span.soft', null, `${pending.length - again} waiting${again ? `, ${again} reopened` : ''}`), h('span.grow'), h('button', { onclick: findForm }, 'Find a call'), h('button.main', { onclick: () => newCall(), title: 'F2' }, 'New call')), callTable(pending, 'Nothing waiting. Press F2 or type NC to start a call.', true));
  fill($('#active'), h('div.head', null, h('h2', null, 'Dispatched calls'), h('span.soft', null, active.length)), callTable(active, 'No calls are dispatched.', false));
  // A filled dot is logged in. After the name: * means it's sending GPS, M means signed on from the website or an app.
  const mark = (u) => h('span', null, h('span.duty', { className: `duty${u.on_duty ? ' in' : ''}`, role: 'img', 'aria-label': u.on_duty ? 'Logged in' : 'Logged off', title: u.on_duty ? 'Logged in' : 'Logged off' }), h('b', { title: u.crew ? `Crew: ${u.crew}` : 'No one is signed on' }, u.callsign),
    u.on_duty && u.signed && h('b', { className: `via${u.linked ? '' : ' lost'}`, title: `${u.gps ? 'Sending GPS' : 'Signed on from the website or an app'}${u.linked ? '' : ', but not heard from in the last 2 minutes'}` }, u.gps ? '*' : 'M'));
  const unitRow = (u, cells) => { const t = () => { picked.has(u.callsign) ? picked.delete(u.callsign) : picked.add(u.callsign); draw(); if (filled && $('#line').value === filled.text) fillLine(filled.id, true); }; return h(`tr.pick${picked.has(u.callsign) ? '.on' : ''}`, { tabIndex: 0, 'aria-selected': picked.has(u.callsign), onclick: t, onkeydown: (e) => e.key === 'Enter' && t() }, h('td', null, mark(u)), cells.map((x) => h('td', null, x))); };
  const unitTable = (heads, list, cells) => h('table', null, h('thead', null, h('tr', null, ['Unit', ...heads].map((x) => h('th', null, x)))), h('tbody', null, list.map((u) => unitRow(u, cells(u)))));
  const callOf = (u) => s.calls.find((x) => x.units.includes(u.id)), inService = s.units.filter((u) => u.on_duty), busy = inService.filter((u) => !status(u.status).available && !callOf(u)), ready = inService.filter((u) => !busy.includes(u)), pill = (u) => chip(status(u.status).label, status(u.status).color);
  fill($('#units'), h('div.head', null, h('h2', null, 'Units'), h('span.soft', null, `${ready.filter((u) => status(u.status).available).length} available`)),
    ready.length > 0 && unitTable(['Status', 'For', 'Call', 'Address'], ready, (u) => [[pill(u), u.log_off && h('div.off', { title: `L ${u.callsign} cancels this` }, 'Logging off after call')], since(u.status_at, now), callOf(u)?.short ?? '', u.place ? h('span', { title: `Location set ${stamp(u.place_at)}` }, u.place, callOf(u) && h('div.soft', null, `Call: ${callOf(u).address}`)) : u.dest ? [u.dest, u.dest_address && h('div.soft', null, u.dest_address)] : callOf(u)?.address ?? '']),
    !inService.length && h('p.empty', null, s.units.length ? 'No units are logged in. Type L and the unit name.' : 'No units yet. An admin can add them under Admin, Units.'),
    busy.length > 0 && [h('div.head', null, h('h2', null, 'Busy'), h('span.soft', null, 'Unable to dispatch')), unitTable(['Status', 'For', 'Reason'], busy, (u) => [pill(u), since(u.status_at, now), [u.status_note, u.place && h('div.soft', null, `At ${u.place}`)]])]);
  fill($('.acts'), s.commands.filter((c) => c.button).map((c) => h('button', { type: 'button', style: { borderLeftColor: c.color }, title: c.format, onclick: () => press(c) }, c.label)));
}
const addressTag = (c) => (c.verified === 'unchecked' ? null : h('div.row', null, c.verified === 'yes' ? h('span.soft', null, 'Address verified') : c.verified === 'override' ? [h('span.tag.warn', null, 'Unverified'), c.unverified_reason] : h('span.tag.no', null, 'Address not verified'), c.status !== 'closed' && h('button', { onclick: () => fixAddress(c.id) }, c.verified === 'no' ? 'Fix or unverify' : 'Change address')));
/** Correct a call's address, or let it through unverified with a reason. */
function fixAddress(id, typed) {
  const c = s.calls.find((x) => x.id === id), chg = s.commands.find((x) => x.actions.some((a) => a.do === 'change_call')), adr = s.commands.find((x) => x.actions.some((a) => a.do === 'set_field' && a.field === 'address')), uv = s.commands.find((x) => x.actions.some((a) => a.do === 'unverify')); if (!c || $('dialog[open]')) return;
  const box = addressBox({ value: typed ?? c.address, strict: s.map.checking }), err = h('p.say.bad', { role: 'alert' }), key = (m, t) => m.fields.find((f) => f.type === t).key;
  const d = dialog(`Address for call ${c.short}`, h('form.stack', { onsubmit: async (e) => {
    e.preventDefault(); const v = await box.value(); if (!v) { err.textContent = 'Pick a match, fix the address, or unverify it with a reason.'; return; }
    if (chg) { if (v.address === c.address && !v.unverify && !v.pick && c.verified !== 'no' || await run({ code: chg.code, args: { target: c.number, ...v } })) { cmdLine.close(); d.close(); } else err.textContent = $('.cmd .say').textContent; return; }
    let good = true; if (!v.unverify || v.address !== c.address) good = adr && await run({ code: adr.code, args: { [key(adr, 'call')]: c.number, address: v.address, pick: v.pick } });
    if (good && v.unverify) good = uv && await run({ code: uv.code, args: { [key(uv, 'call')]: c.number, reason: v.unverify, note: v.unverify } });
    if (good) d.close(); else err.textContent = $('.cmd .say').textContent;
  } }, box.el, err, h('div', null, h('button.main', null, 'Save address')))); box.input.focus();
}
/** One call: details, times and notes. Used by both the middle panel and the message window. */
function callView(d) {
  const c = d.call, b = boxUnits(s.calls.find((x) => x.id === c.id), s), reopen = s.commands.find((x) => x.actions.length === 1 && x.actions[0].do === 'reopen_call' && x.fields.length === 1);
  return [h('div.head', null, h('h2.grow', null, `Call ${c.number}`), c.status !== 'closed' && c.reopened && h('span.reopened', null, 'Reopened'), c.status === 'closed' && [h('span.soft', null, 'Closed'), reopen && h('button', { onclick: () => run({ code: reopen.code, args: { [reopen.fields[0].key]: c.number } }) }, 'Reopen')], h('a.btn', { href: `/print?id=${c.id}&go=1`, target: '_blank' }, 'Print')),
    h('div.stack', { style: { padding: '12px' } }, h('div.addr', null, c.address), addressTag(c), c.details.weapons && h('div', null, h('span.tag.no', null, 'Weapons'), ` ${c.details.weapons}`), c.cross_street && h('div', null, `Cross street: ${c.cross_street}`), CALL_DETAILS.filter(([k]) => k !== 'weapons' && c.details[k]).map(([k, l]) => h('div', null, `${l}: ${c.details[k]}`)), h('div.row', null, chip(c.type_label, s.types.find((t) => t.code === c.type)?.color ?? '#5b7083'), `Priority ${c.priority}`, h('span.soft', null, `Received ${new Date(c.created_at).toDateString() === new Date().toDateString() ? time(c.created_at) : stamp(c.created_at)}`)),
      (c.caller || c.phone) && h('div', null, 'Caller: ', [c.caller, c.phone].filter(Boolean).join(', ')), c.disposition && h('div', null, `Disposition: ${c.disposition}`), c.status !== 'closed' && c.verified !== 'no' && c.lat == null && h('span.soft', null, 'Not on the map yet.'),
      b && h('div.boxed', null, h('b', null, b.name), h('div', null, b.units.length ? `Units: ${b.units.join(', ')}` : b.skipped.length ? 'No units are free' : 'No units set for this type of call'), b.skipped.length > 0 && h('div.bad', null, skippedText(b)))),
    d.units.length ? h('div', { style: { overflowX: 'auto' } }, timesTable(d)) : null, logList(d.log)];
}
async function loadDetail() {
  const id = sel, box = $('#detail');
  if (!id) { detail = null; return fill(box, h('p.empty', null, 'Select a call to see its timeline. Double-click one to open it in a window and start a dispatch command for it.')); }
  try { const d = await api(`calls/${id}?as=dispatcher`); if (id !== sel) return; detail = d; } catch (e) { if (!detail) fill(box, h('p.empty.bad', null, e.message)); return; }
  fill(box, callView(detail));
}
// ---------- call entry: its own window, so the rest of the screen and the command line keep working ----------
let entry = null;
function newCall(start = {}) {
  if (entry) { entry.focusFirst(); return; }
  const text = (p) => h('input', { autocomplete: 'off', ...p }), yesNo = () => select({}, [['', ''], ['Yes', 'Yes'], ['No', 'No']]);
  const f = { type: text({ required: true, value: start.type ?? '', placeholder: 'MED' }), priority: select({}, [['', 'Usual'], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, n])]), lat: text({ inputMode: 'decimal' }), lon: text({ inputMode: 'decimal' }), add_location: text(), cross_street: text(), caller: text(), phone: text({ type: 'tel' }), caller_address: text(), source: text(), anonymous: yesNo(), contact: yesNo(), weapons: text(), drugs: text(), notes: h('textarea', { rows: 5, value: start.notes ?? '' }), inc_name: text(), agency: text(), service: text(), group: text(), area: text(), district: text() };
  f.type.setAttribute('list', 'entrytypes'); f.source.setAttribute('list', 'entrysources');
  const typeName = h('span.soft'), err = h('p.say.bad', { role: 'alert' }), recent = h('div.recent'), warn = h('div'), shut = h('button.plain', { onclick: () => close() }, 'Close');
  const typeOf = () => s.types.find((t) => t.active && [t.code, t.label].some((x) => x.toLowerCase() === f.type.value.trim().toLowerCase()));
  const nameType = () => { const t = typeOf(); typeName.textContent = t ? `${t.label}, usually priority ${t.priority}` : f.type.value.trim() ? 'Not a type on the list' : ''; }; f.type.oninput = nameType; nameType();
  let mark = null, marking = false, tab = 'all', turn = 0;
  const pinAt = (lon, lat) => { mark?.remove(); mark = map?.marker([lon, lat]) ?? null; };
  const placed = (p) => { [f.lon.value, f.lat.value] = p.map((x) => x.toFixed(6)); pinAt(...p); };
  const address = addressBox({ value: start.address ?? '', strict: s.map.checking, onMatch: (m) => { placed([m.lon, m.lat]); map?.go({ lon: m.lon, lat: m.lat }); same(); } });
  address.input.addEventListener('input', () => { f.lat.value = f.lon.value = ''; mark?.remove(); mark = null; fill(warn); });
  const markBtn = h('button', { type: 'button', onclick: () => { marking = !marking; map?.draw(marking ? (p) => { placed(p); stopMark(); } : null); markBtn.textContent = marking ? 'Click the map' : 'Mark on map'; } }, 'Mark on map'), stopMark = () => { marking = false; map?.draw(null); markBtn.textContent = 'Mark on map'; };
  f.lat.onchange = f.lon.onchange = () => { const p = [f.lon.value, f.lat.value].map((x) => (x.trim() === '' ? NaN : Number(x))); if (p.every(Number.isFinite)) { pinAt(...p); map?.go({ lon: p[0], lat: p[1] }); } };

  // Recent calls, and any others at this address or from this phone, so the same emergency isn't entered twice.
  const TABS = [['all', 'Last 24 hours'], ['address', 'Same address'], ['phone', 'Same phone']];
  const list = async () => {
    const mine = ++turn, a = new URLSearchParams({ as: 'dispatcher' }), addr = address.input.value.replace(/\s*\(.*\)$/, '').trim(), phone = f.phone.value.replace(/\D/g, '');
    if (tab === 'all') a.set('from', new Date(Date.now() - 864e5).toISOString()); if (tab === 'address') a.set('address', addr); if (tab === 'phone') a.set('phone', phone);
    let r = []; if (tab === 'all' || (tab === 'address' && addr) || (tab === 'phone' && phone.length > 6)) { try { r = await api(`calls?${a}`); } catch { /* the list is a help, not a requirement */ } } if (mine !== turn) return;
    fill(recent, h('div.row', { style: { padding: '6px 0' } }, TABS.map(([k, l]) => h('button', { type: 'button', 'aria-pressed': tab === k, onclick: () => { tab = k; list(); } }, l))),
      r.length ? h('table', null, h('thead', null, h('tr', null, ['No.', 'Received', 'Type', 'Pri', 'Address', 'State'].map((x) => h('th', null, x)))), h('tbody', null, r.slice(0, 50).map((c) => h('tr.pick', { tabIndex: 0, onclick: () => { results = null; showCall(c.id); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); results = null; showCall(c.id); } } }, h('td', null, h('b', null, c.short)), h('td', null, stamp(c.created_at)), h('td', null, c.type), h('td', null, c.priority), h('td', null, c.address), h('td', null, c.status === 'closed' ? c.disposition || 'Closed' : h('b', null, c.status === 'pending' ? 'Pending' : 'Dispatched')))))) : h('p.empty', { style: { padding: '8px 0' } }, tab === 'address' && !addr ? 'Type an address first.' : tab === 'phone' && phone.length < 7 ? 'Type a phone number first.' : 'None.'));
  };
  const same = async () => {
    const addr = address.input.value.replace(/\s*\(.*\)$/, '').trim(); if (!addr) return; let r; try { r = await api(`calls?${new URLSearchParams({ as: 'dispatcher', address: addr })}`); } catch { return; }
    const open = r.filter((c) => c.status !== 'closed');
    fill(warn, open.length > 0 && h('div.dup', { role: 'alert' }, h('b', null, `Already an open call here: `), open.map((c) => h('button', { type: 'button', onclick: () => { results = null; showCall(c.id); } }, `${c.short} ${c.type_label}`))));
    if (r.length && tab !== 'address') { tab = 'address'; list(); } else if (tab === 'address') list();
  };
  f.phone.onchange = () => { if (tab === 'phone') list(); };

  const typed = () => [address.input, ...Object.values(f)].some((el) => el.value.trim());
  const close = (sure) => { if (!sure && typed() && shut.dataset.sure !== '1') { shut.dataset.sure = '1'; shut.textContent = 'Discard this call?'; setTimeout(() => { shut.dataset.sure = ''; shut.textContent = 'Close'; }, 4000); return; } stopMark(); mark?.remove(); entry.shut(); entry = null; $('#line').focus(); };
  const send = async (e) => {
    e.preventDefault(); err.textContent = ''; const t = typeOf(); if (!t) { err.textContent = 'Pick an incident type from the list.'; f.type.focus(); return; }
    const a = await address.value(); if (!a) { err.textContent = 'The address has to verify before this call can be sent. Pick a match, or unverify it with a reason.'; address.input.focus(); return; }
    const args = { ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()]).filter(([, v]) => v)), ...a, type: t.code };
    const nc = s.commands.find((x) => x.actions.some((y) => y.do === 'create_call')); sendBtn.disabled = true; const good = await run({ code: nc?.code ?? 'NC', args }); sendBtn.disabled = false;
    if (!good) { err.textContent = $('.cmd .say').textContent; return; }
    if (start.address) { cmdLine.close(); $('#line').value = ''; } close(true);
  };
  const sendBtn = h('button.main', null, 'Send call');
  entry = floating('.entry', 'Call entry', 'entry', { x: Math.max(20, innerWidth / 2 - 460), y: 60 });
  entry.focusFirst = () => address.input.focus();
  fill($('.bar', entry), h('h2.grow', null, 'Call entry'), shut);
  fill($('.body', entry), h('form.stack', { onsubmit: send, style: { padding: '12px' } }, h('datalist', { id: 'entrytypes' }, s.types.filter((t) => t.active).map((t) => h('option', { value: t.code }, t.label))), h('datalist', { id: 'entrysources' }, ['911', 'Phone', 'Radio', 'Walk-in', 'Alarm company', 'Text'].map((x) => h('option', { value: x }))),
    h('div.eg', null, h('div.e4', null, address.el, warn), h('div.e2.stack', { style: { gap: '4px' } }, field('Type', f.type), typeName),
      h('div.e3', null, field('More about the location', f.add_location)), h('div.e2', null, field('Cross street', f.cross_street)), field('Priority', f.priority),
      h('div.e2', null, field('Latitude', f.lat)), h('div.e2', null, field('Longitude', f.lon)), h('div.e2', { style: { alignSelf: 'end' } }, markBtn),
      h('div.e2', null, field('Name', f.caller)), h('div.e2', null, field('Phone', f.phone)), h('div.e2', null, field('Source', f.source)),
      h('div.e4', null, field('Caller address', f.caller_address)), field('Anonymous', f.anonymous), field('Wants contact', f.contact),
      h('div.e3', null, field('Weapons', f.weapons)), h('div.e3', null, field('Drugs or alcohol', f.drugs))),
    field('Comments', f.notes), h('details', null, h('summary', null, 'More'), h('div.eg', { style: { paddingTop: '8px' } }, [['inc_name', 'Incident name'], ['agency', 'Agency'], ['service', 'Service'], ['group', 'Group'], ['area', 'Area'], ['district', 'District']].map(([k, l]) => h('div.e2', null, field(l, f[k]))))),
    h('div.foot', null, sendBtn, err)), h('div', { style: { padding: '0 12px 12px' } }, recent));
  list(); if (start.address) same(); address.input.focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && win && !$('dialog[open]')) closeWin(); if (e.key === 'F2' && s) { e.preventDefault(); newCall(); } });

async function refresh() {
  const first = !s; s = await api('state?as=dispatcher'); skew = s.now - Date.now();
  picked = new Set([...picked].filter((c) => s.units.some((u) => u.callsign === c)));
  // A unit the box picked may have gone on another call or logged out since. Take it off before it's sent.
  if (boxed) { const k = s.calls.find((c) => c.id === boxed), gone = [...picked].filter((n) => { const u = s.units.find((x) => x.callsign === n); return !u.on_duty || !status(u.status).available || s.calls.some((c) => c.units.includes(u.id)); });
    if (gone.length) { const live = filled && $('#line').value === filled.text; gone.forEach((n) => picked.delete(n)); if (live && k) { fillLine(boxed, 'quiet'); say(`${gone.join(', ')} ${gone.length > 1 ? 'are' : 'is'} no longer free, so ${gone.length > 1 ? 'they were' : 'it was'} taken off the line.`, false); } } }
  if (first) {
    topbar($('.top'), { agency: s.agency, me: s.me, here: '/dispatch', extra: h('b.bad', { id: 'link', hidden: true, role: 'alert' }, 'No connection to the server. What you see may be out of date.') });
    // Clearing or replacing the line lets go of the box's units, so another command can't use them by mistake.
    $('#line').addEventListener('input', () => { if (boxed && filled && !$('#line').value.startsWith(filled.text.split(' ').slice(0, 2).join(' '))) { picked.clear(); boxed = filled = null; draw(); } });
    cmdLine = commandLine($('.cmd'), { run, unitsFor: (cmd, text) => { if (cmd !== sender()) return null; const n = text.trim().replace(/^[.#]/, ''), c = s.calls.find((x) => String(x.short) === n || x.number === n); return boxUnits(c, s)?.units.join(' '); }, commands: () => s.commands, state: () => s, start: (cmd) => {
      // The boxes start with the call you have selected and the units you've picked.
      const out = {}, c = s.calls.find((x) => x.id === sel); for (const f of cmd.fields) { if (f.type === 'call' && c) out[f.key] = `.${c.short}`; if (f.type === 'units' && picked.size) out[f.key] = [...picked].join(' '); if ((f.type === 'unit' || f.type === 'target') && picked.size === 1) out[f.key] = [...picked][0]; if (f.type === 'target' && picked.size > 1 && cmd.actions.some((a) => a.do === 'close_call')) out[f.key] = [...picked].join(' '); if (f.type === 'target' && !picked.size && c) out[f.key] = `.${c.short}`; } return out;
    } });
    createMap($('#map'), { info: s.map, onCall: (c) => { if (sel !== c.id) pick(c.id); }, onUnit: (u) => { picked.add(u.callsign); draw(); } }).then((m) => { map = m; m.sync(); m.show(s); }).catch((e) => fill($('#map'), h('p.empty', null, `The map can't be shown on this computer: ${e.message}`)));
  } else if (map && (s.map.itemsVersion !== mapV || verOf(s.map) !== baseV)) map.sync();
  mapV = s.map.itemsVersion; baseV = verOf(s.map);
  draw(); map?.show(s); await loadDetail(); if (win && shown) await showCall(shown, true);
}
let mapV, baseV; const verOf = (m) => `${m.basemap?.version} ${m.satellite?.version}`;
live(refresh, (up) => { const l = $('#link'); if (l) l.hidden = up; });
setInterval(() => s && !$('dialog[open]') && draw(), 30000);
