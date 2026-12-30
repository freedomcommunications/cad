import { $, h, api, fill, live, topbar, chip, time, since, askFields, logList, commandLine, store, inkOn, dialog } from './lib.js';
import { CALL_DETAILS } from './search-boxes.js';
import { createMap, savedMap, saveMap } from './map.js';
let s = store.get('unitState'), map, tab = 'mine', online = true, detail = null, skew = 0, started = false, lastSync = store.get('mapSync', 0), sending = false, saving = '';
let queue = store.get('queue', []);
const unit = () => s.units.find((u) => u.id === s.me.unitId), mine = () => s.calls.find((c) => c.units.includes(s.me.unitId));
const say = (t, ok = true) => { const o = $('.cmd .say'); o.textContent = t; o.style.color = ok ? '' : '#8c1208'; };
const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');

// With no signal, status changes wait here and go out in order, stamped with when they really happened.
async function run(input) {
  const e = { ...input, clientId: newId(), madeAt: Date.now(), by: s.me.name, unitId: s.me.unitId, expectCall: mine()?.id ?? null };
  if (queue.length) { keep(e); flush(); return true; }
  try { const r = await api('command', { as: 'unit', ...input, clientId: e.clientId }); say(r.message, r.ok); if (r.ok) { if (r.openCall) location.href = `/recall?as=unit&id=${r.openCall}`; await refresh(); } return r.ok; } catch (x) { if (!x.offline) { say(x.message, false); return false; } link(false); keep(e); return true; }
}
function keep(e) {
  queue.push(e); store.set('queue', queue);
  const code = (e.code ?? e.line.trim().split(/[\s.]+/)[0]).toUpperCase(), cmd = s.commands.find((c) => c.code === code || c.aliases.includes(code)), a = cmd?.actions.find((x) => x.do === 'set_status'), u = unit();
  if (a && u) { u.status = a.status; u.status_at = new Date(e.madeAt + skew).toISOString(); const c = mine(); if (c && s.statuses.find((x) => x.code === a.status)?.clears_call) c.units = c.units.filter((id) => id !== u.id);
    // Show the new destination right away, before it has been sent.
    const to = cmd.actions.find((x) => x.do === 'set_dest'); if (to) { u.dest = to.text.replace(/\{(\w+)\}/g, (_, k) => e.args?.[k] ?? '').trim() || 'Destination saved'; u.dest_address = to.address ?? ''; u.dest_lat = null; } else if (!cmd.actions.some((x) => x.do === 'end_transport')) u.dest = ''; }
  if (u && a && !cmd.actions.some((x) => x.do === 'end_transport') && s.statuses.find((x) => x.code === a.status)?.needs_call) u.place = '';
  if (u && cmd?.actions.some((x) => x.do === 'set_place')) { u.place = e.args ? e.args.location ?? '' : e.line.trim().replace(/^\S+\s*/, ''); u.place_lat = null; }
  if (u && cmd?.actions.some((x) => x.do === 'clear_unit')) {
    const c = mine(), free = s.statuses.find((x) => x.available); if (free) { u.status = free.code; u.status_at = new Date(e.madeAt + skew).toISOString(); } u.dest = '';
    if (c) { c.units = c.units.filter((id) => id !== u.id); if (!c.units.length) s.calls = s.calls.filter((x) => x !== c); }
  }
  say(`${cmd?.label ?? code} saved. It will send when you're back in range.`); draw();
}
async function flush() {
  if (sending || !queue.length) return; sending = true; const refused = [];
  try {
    while (queue.length) {
      const { madeAt, by, unitId, clientId, expectCall, ...input } = queue[0];
      if (unitId === s.me.unitId && by === s.me.name) { const r = await api('command', { as: 'unit', ...input, clientId, expectCall, ageMs: Date.now() - madeAt }); if (!r.ok) refused.push([madeAt, r.message]);
        // Each update builds on the one before it, so the next one expects the call this one left the unit on.
        if (queue[1]) queue[1].expectCall = r.ok ? r.callNow : expectCall; } else refused.push([madeAt, 'This was saved by a different person or unit, so it was not sent.']);
      queue.shift(); store.set('queue', queue);
    }
    say('Everything saved offline has been sent.');
  } catch { /* still out of range; try again on the next check */ }
  sending = false; draw();
  if (refused.length) dialog('Some updates were not accepted', h('div.stack', null, h('p', null, 'Tell dispatch about these:'), h('ul', null, refused.map(([t, m]) => h('li', null, `${time(t)}: ${m}`)))));
}
function link(up) { online = up; if (started) draw(); }
/** Clearing asks how the call ended. There's no way past it without picking a dispo. */
function clearCall(cmd) {
  const c = mine(), others = c.units.filter((id) => id !== s.me.unitId).map((id) => s.units.find((x) => x.id === id)?.callsign).filter(Boolean), comment = h('textarea', { rows: 2, autocomplete: 'off' }), send = h('button.main', { disabled: true, style: { padding: '14px', fontSize: '17px' } }, 'Clear');
  let chosen = null; const picks = s.dispos.map((x) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { chosen = x; picks.forEach((b, i) => { b.setAttribute('aria-pressed', s.dispos[i] === x); }); send.disabled = false; } }, x.label));
  const d = dialog('Choose a dispo', h('form.stack', { onsubmit: async (e) => {
    e.preventDefault(); if (!chosen || send.disabled) return; send.disabled = true;
    if (mine()?.id !== c.id) { d.close(); say('Your call changed while this was open, so nothing was cleared.', false); return; }
    if (await run({ code: cmd.code, args: { disposition: chosen.code, ...(comment.value.trim() && { comment: comment.value.trim() }) } })) d.close(); else send.disabled = false;
  } }, s.dispos.length ? h('div.dispos', { role: 'group', 'aria-label': 'Dispo' }, picks) : h('p.bad', null, 'There are no dispos set up. An admin can add them under Admin, Dispositions.'), h('label.f', null, 'Comment (optional)', comment), others.length > 0 && h('p.soft', null, `${others.join(', ')} ${others.length > 1 ? 'are' : 'is'} still on this call, so it stays open.`), send));
}
const press = async (cmd) => {
  if (cmd.actions.some((x) => x.do === 'clear_unit')) return clearCall(cmd); const a = await askFields(cmd, s, {}, { hide: ['unit', 'units', 'call', 'target'] }); if (a) run({ code: cmd.code, args: a }); };

// The note box stays tied to the call you started typing on, even if you're moved to another one mid-sentence.
let noteCall = null;
const noteCmd = () => s.commands.find((x) => x.fields.some((f) => f.type === 'target') && x.actions.length === 1 && x.actions[0].do === 'log');
function drawNote() {
  const c = mine(), typed = $('#note').value.trim() !== ''; if (!typed || !noteCall) noteCall = c ? { number: c.number, short: c.short } : null;
  $('.notebox').hidden = !noteCall || !noteCmd() || !unit(); if (noteCall) $('.notebox label').textContent = `Note on call ${noteCall.short}`;
}
async function sendNote() {
  const box = $('#note'), text = box.value.trim(), cmd = noteCmd(); if (!text || !noteCall || !cmd || $('.notebox button').disabled) return;
  $('.notebox button').disabled = true;
  if (await run({ code: cmd.code, args: { target: noteCall.number, [cmd.fields.find((f) => f.type === 'text').key]: text } }) && box.value.trim() === text) box.value = '';
  $('.notebox button').disabled = false; drawNote();
}
function draw() {
  const u = unit(), c = mine(), now = Date.now() + skew, st = u && s.statuses.find((x) => x.code === u.status), band = $('.band');
  fill(band, u ? [h('span', null, `${u.callsign}: ${st.label}`), h('span', { style: { fontWeight: 400 } }, since(u.status_at, now)), u.place && h('span', null, `At ${u.place}`), u.log_off && h('span', null, 'You will be logged off when you clear')] : 'Not signed on', h('span.grow'),
    !online && h('span', null, 'No connection, showing the last update'), queue.length > 0 && h('span', null, `${queue.length} waiting to send`), u && online && !queue.length && h('button', { onclick: () => { location.href = '/signon'; } }, 'Change unit'));
  band.style.background = st?.color ?? 'var(--raised)'; band.style.color = st ? inkOn(st.color) : '';
  $('.acts').hidden = $('.cmd').hidden = !u;
  const T = (id, label, cls) => h(`button${cls ?? ''}`, { 'aria-pressed': tab === id, onclick: () => { tab = id; document.body.classList.toggle('showmap', id === 'map'); if (id === 'map') map?.map.resize(); draw(); } }, label);
  fill($('.tabs'), T('mine', 'My call'), T('all', `All calls (${s.calls.length})`), T('map', 'Map', '.maptab'));
  drawNote();
  if (!u) return;
  // "Back in service" only shows while the crew is busy or out of service. Dispatch clears them from calls.
  const does = (x, k) => x.actions.some((a) => a.do === k), away = !c && !st.available;
  fill($('.acts'), s.commands.filter((x) => (does(x, 'unit_login') ? away : does(x, 'clear_unit') ? !!c : (x.button && x !== noteCmd()) || does(x, 'create_call'))).map((x) => { const back = does(x, 'unit_login'), color = back ? s.statuses.find((y) => y.available)?.color ?? x.color : x.color; return h('button', { style: { background: color, color: inkOn(color) }, onclick: () => press(x) }, back ? 'Back in service' : x.label); }));
  if (tab === 'all') fill($('#view'), s.calls.length ? h('table', null, h('thead', null, h('tr', null, ['No.', 'Type', 'Address', 'Units', 'Age'].map((x) => h('th', null, x)))), h('tbody', null, s.calls.map((k) => h(`tr.pick${k === c ? '.on' : ''}`, { onclick: () => map?.go(k) }, h('td', null, h('b', null, k.short)), h('td', null, chip(k.type, s.types.find((t) => t.code === k.type).color)), h('td', null, k.address), h('td', null, k.units.map((id) => s.units.find((x) => x.id === id)?.callsign).join(' ') || (k.reopened ? 'Reopened' : 'Waiting')), h('td', null, since(k.created_at, now)))))) : h('p.empty', null, 'No open calls.'));
  else fill($('#view'), c ? [h('div.stack', { style: { padding: '14px' } }, h('div.row', null, chip(s.types.find((t) => t.code === c.type).label, s.types.find((t) => t.code === c.type).color), h('span', null, `Priority ${c.priority}`), h('span.soft', null, `Call ${c.short}, received ${time(c.created_at)}`)), u.dest ? [h('div.addr', null, u.dest), u.dest_address && h('div', { style: { fontSize: '17px' } }, u.dest_address), h('div.soft', null, `Call address: ${c.address}`)] : h('div.addr', null, c.address), c.verified === 'override' && h('div', null, h('span.tag.warn', null, 'Address unverified'), ` ${c.unverified_reason}`), c.verified === 'no' && h('div', null, h('span.tag.no', null, 'Address not verified')), c.details.weapons && h('div', null, h('span.tag.no', null, 'Weapons'), ` ${c.details.weapons}`), c.cross_street && h('div', null, `Cross street: ${c.cross_street}`), CALL_DETAILS.filter(([k]) => k !== 'weapons' && c.details[k]).map(([k, l]) => h('div', null, `${l}: ${c.details[k]}`)), (c.caller || c.phone) && h('div', null, 'Caller: ', c.caller, ' ', c.phone && h('a', { href: `tel:${c.phone}`, style: { color: 'inherit' } }, c.phone)), (u.dest ? u.dest_lat != null : c.lat != null) && h('div', null, h('button', { onclick: () => { map?.go(u.dest ? { lat: u.dest_lat, lon: u.dest_lon } : c); if (matchMedia('(max-width:800px)').matches) { tab = 'map'; document.body.classList.add('showmap'); draw(); } } }, 'Show on map'))), detail?.call.id === c.id && logList(detail.log)] : h('p.empty', null, "You're not on a call. New calls appear here on their own, or press New call to start one."),
    h('div', { id: 'offmap', style: { padding: '14px' } }, mapCopy()));
}
const saved = {}, KINDS = [['basemap', 'street map'], ['satellite', 'satellite photos']];
function mapCopy() {
  const all = KINDS.filter(([k]) => s.map[k]), need = all.filter(([k]) => saved[k] !== s.map[k].version); if (!all.length) return null;
  if (saving) return h('p.soft', null, saving);
  if (!need.length) return h('p.soft', null, `The ${all.map((x) => x[1]).join(' and ')} ${all.length > 1 || all[0][0] === 'satellite' ? 'are' : 'is'} saved on this device.`);
  const mb = Math.max(1, Math.round(need.reduce((n, [k]) => n + s.map[k].size, 0) / 1e6));
  return [h('p.soft', null, `Save the ${need.map((x) => x[1]).join(' and ')} here so the map works without a signal.`), h('button', { style: { marginTop: '6px' }, onclick: getMap }, `Save map (${mb} MB)`)];
}
async function getMap() {
  saving = 'Saving the map'; draw();
  try { for (const [k, name] of KINDS) if (s.map[k] && saved[k] !== s.map[k].version) { saved[k] = (await saveMap(k, s.map[k], (p) => { saving = `Saving the ${name}: ${p}%`; const o = $('#offmap'); if (o) fill(o, mapCopy()); })).version; } await map?.setBase(s.map); } catch (e) { say(e.message, false); }
  saving = ''; draw();
}
function start() {
  if (started) return; started = true;
  topbar($('.top'), { agency: s.agency, me: s.me, here: '/unit' });
  commandLine($('.cmd'), { run, commands: () => s.commands, state: () => s });
  $('.notebox').addEventListener('submit', (e) => { e.preventDefault(); sendNote(); });
  $('#note').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendNote(); } });
  for (const [k] of KINDS) savedMap(k).then((m) => { saved[k] = m?.version; draw(); });
  createMap($('#map'), { info: s.map, onCall: () => {} }).then(async (m) => { map = m; m.show(s); await syncMap(true).catch(() => {}); }).catch((e) => fill($('#map'), h('p.empty', null, `The map can't be shown on this device: ${e.message}`)));
  // Browsers only share GPS on secure (https) pages; the installed apps won't have that limit.
  if (isSecureContext && navigator.geolocation) { let last = 0; navigator.geolocation.watchPosition((p) => { if (Date.now() - last < 15000 || !s.me.unitId) return; last = Date.now(); api('location', { lat: p.coords.latitude, lon: p.coords.longitude }).catch(() => {}); }, () => {}, { enableHighAccuracy: true }); }
}
async function syncMap(now) { if (!map || (!now && Date.now() - lastSync < s.map.syncSeconds * 1000)) return; await map.sync(); lastSync = Date.now(); store.set('mapSync', lastSync); }
let hadCall;
async function refresh() {
  const n = await api('state?as=unit'); if (!n.me.unitId) { store.set('unitState', null); location.replace('/signon'); return; } s = n; skew = s.now - Date.now(); store.set('unitState', s); online = true; start();
  if (queue.length) await flush();
  const c = mine(); if (c) { try { detail = await api(`calls/${c.id}?as=unit`); } catch (e) { if (e.offline) throw e; } }
  if (c && hadCall !== c.id && hadCall !== undefined) { tab = 'mine'; document.body.classList.remove('showmap'); map?.go(c); }
  hadCall = c?.id ?? null;
  draw(); map?.show(s); await syncMap().catch(() => {});
}
if (s) { start(); draw(); }
live(refresh, link);
setInterval(() => s && draw(), 30000);
