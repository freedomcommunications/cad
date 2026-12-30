import { $, h, api, fill, topbar, field, select, chip, dialog } from './lib.js';
import { createMap } from './map.js';
const check = (label, on = false) => { const i = h('input', { type: 'checkbox', checked: !!on }); const l = h('label.c', null, i, label); l.input = i; return l; };
const inp = (v = '', p = {}) => h('input', { value: v ?? '', autocomplete: 'off', ...p });
const word = { admin: 'Admin', dispatcher: 'Dispatcher', unit: 'Unit' };

/** One edit window for every kind of record. */
function edit(title, body, save, del) {
  const err = h('p.say.bad', { role: 'alert' });
  const attempt = async (f) => { try { err.textContent = ''; await f(); d.close(); show(); } catch (e) { err.textContent = e.message; } };
  const d = dialog(title, h('form.stack', { onsubmit: (e) => { e.preventDefault(); attempt(save); } }, body, err, h('div.row', null, h('button.main', null, 'Save'), del && h('button', { type: 'button', onclick: (e) => { if (e.target.dataset.sure) attempt(del); else { e.target.dataset.sure = 1; e.target.textContent = 'Delete for good?'; } } }, 'Delete'))), { wide: title.includes('command') });
  return d;
}
const table = (heads, rows, open, cells) => h('table', null, h('thead', null, h('tr', null, heads.map((x) => h('th', null, x)))), h('tbody', null, rows.map((r) => h(`tr.pick${r.active === false ? '.off' : ''}`, { tabIndex: 0, onclick: () => open(r), onkeydown: (e) => e.key === 'Enter' && open(r) }, cells(r).map((c) => h('td', null, c))))));
const head = (title, about, btn, fn) => [h('div.row', null, h('h1.grow', null, title), btn && h('button.main', { onclick: fn }, btn)), h('p.soft', null, about)];
const put = (t, r, key, b) => api(`admin/${t}${r ? `/${encodeURIComponent(r[key])}` : ''}`, b);
const del = (t, r, key) => r && (() => api(`admin/${t}/${encodeURIComponent(r[key])}/delete`, {}));   // a plain POST: some firewalls block DELETE requests

const pages = {
  async Users() {
    const [users, units] = await Promise.all([api('admin/users'), api('admin/units')]);
    const open = (u) => {
      const f = { name: inp(u?.name), username: inp(u?.username, { required: true, autocapitalize: 'none' }), password: inp('', { type: 'password', autocomplete: 'new-password', required: !u, minLength: 8 }) };
      const roles = Object.entries(word).map(([k, l]) => Object.assign(check(l, u?.roles.includes(k)), { key: k })), us = units.map((x) => Object.assign(check(x.callsign, u?.units.includes(x.id)), { key: x.id })), active = check('Can sign in', u ? u.active : true);
      const box = h('fieldset', null, h('legend', null, 'Units they can sign on to'), us.length ? h('div', null, us) : h('p.soft', null, 'Add units first.')), sync = () => { box.hidden = !roles[2].input.checked; }; roles[2].input.onchange = sync; sync();
      edit(u ? 'Edit user' : 'Add user', [h('div.two', null, field('Name', f.name), field('Username', f.username)), field(u ? 'New password (leave blank to keep the current one)' : 'Password (at least 8 characters)', f.password), h('fieldset', null, h('legend', null, 'Roles'), h('div', null, roles)), box, active],
        () => put('users', u, 'id', { name: f.name.value, username: f.username.value, password: f.password.value, roles: roles.filter((r) => r.input.checked).map((r) => r.key), units: us.filter((r) => r.input.checked).map((r) => r.key), active: active.input.checked }));
    };
    return [head('Users', 'Each person gets their own login. Only the dispatcher role can open the dispatch screen.', 'Add user', () => open()), table(['Name', 'Username', 'Roles', 'Units', 'Sign in'], users, open, (u) => [h('b', null, u.name), u.username, u.roles.map((r) => word[r]).join(', '), u.units.map((id) => units.find((x) => x.id === id)?.callsign).join(' '), u.active ? 'On' : 'Off'])];
  },
  async Units() {
    const [rows, users] = await Promise.all([api('admin/units'), api('admin/users')]), crew = users.filter((x) => x.roles.includes('unit'));
    const open = (u) => { const who = crew.map((x) => Object.assign(check(x.name, u && x.units.includes(u.id)), { key: x.id })); const f = { callsign: inp(u?.callsign, { required: true, placeholder: 'EMA1' }), kind: inp(u?.kind, { placeholder: 'Ambulance' }), sort: inp(u?.sort ?? 100, { type: 'number' }), grp: inp(u?.grp), vehicle: inp(u?.vehicle), radio: inp(u?.radio) }, active = check('In use', u ? u.active : true); edit(u ? 'Edit unit' : 'Add unit', [h('div.two', null, field('Callsign (no spaces)', f.callsign), field('Kind', f.kind), field('Group', f.grp), field('Vehicle', f.vehicle), field('Radio', f.radio), field('Order in the list', f.sort)), h('fieldset', null, h('legend', null, 'Who can sign on to this unit'), who.length ? h('div', null, who) : h('p.soft', null, 'No one has the Unit role yet. Give it to people under Users.')), active], () => put('units', u, 'id', { callsign: f.callsign.value, kind: f.kind.value, sort: f.sort.value, grp: f.grp.value, vehicle: f.vehicle.value, radio: f.radio.value, active: active.input.checked, users: who.filter((x) => x.input.checked).map((x) => x.key) }), del('units', u, 'id')); };
    return [head('Units', 'New units start logged out. Only the people you approve can sign on to a unit.', 'Add unit', () => open()), rows.length ? table(['Callsign', 'Kind', 'Who can sign on', 'Logged in', 'In use'], rows, open, (u) => [h('b', null, u.callsign), u.kind, crew.filter((x) => x.units.includes(u.id)).map((x) => x.name).join(', ') || h('span.soft', null, 'No one yet'), u.on_duty ? 'Yes' : 'No', u.active ? 'Yes' : 'No']) : h('p.empty', null, 'No units yet. Add your first one.')];
  },
  async 'Incident types'() {
    const rows = await api('admin/incident_types');
    const open = (t) => { const f = { code: inp(t?.code, { required: true }), label: inp(t?.label, { required: true }), priority: select({ value: t?.priority ?? 3 }, [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, n])), color: inp(t?.color ?? '#d9822b', { type: 'color' }) }, active = check('Can be used for new calls', t ? t.active : true); edit(t ? 'Edit incident type' : 'Add incident type', [h('div.two', null, field('Code', f.code), field('Name', f.label), field('Usual priority (1 is highest)', f.priority), field('Color', f.color)), active], () => put('incident_types', t, 'code', { ...Object.fromEntries(Object.entries(f).map(([k, e]) => [k, e.value])), active: active.input.checked }), del('incident_types', t, 'code')); };
    return [head('Incident types', 'The code is what dispatchers type.', 'Add incident type', () => open()), table(['Code', 'Name', 'Priority', 'In use'], rows, open, (t) => [chip(t.code, t.color), t.label, t.priority, t.active ? 'Yes' : 'No'])];
  },
  async Dispositions() {
    const rows = await api('admin/dispositions');
    const open = (t) => { const f = { code: inp(t?.code, { required: true, placeholder: 'TRN' }), label: inp(t?.label, { required: true, placeholder: 'Transported' }) }, active = check('Can be used', t ? t.active : true); edit(t ? 'Edit dispo' : 'Add dispo', [h('div.two', null, field('Code to type', f.code), field('Name', f.label)), active], () => put('dispositions', t, 'code', { code: f.code.value, label: f.label.value, active: active.input.checked }), del('dispositions', t, 'code')); };
    return [head('Dispositions', 'How a call ended. Dispatch picks one when closing a call with C. Changing this list never changes calls that are already closed.', 'Add dispo', () => open()), table(['Code', 'Name', 'In use'], rows, open, (t) => [h('b', null, t.code), t.label, t.active ? 'Yes' : 'No'])];
  },
  async Statuses() {
    const rows = await api('admin/statuses');
    const open = (t) => { const f = { code: inp(t?.code, { required: true }), label: inp(t?.label, { required: true }), color: inp(t?.color ?? '#5b7083', { type: 'color' }), sort: inp(t?.sort ?? 100, { type: 'number' }) }, k = { available: check('Unit can be dispatched', t?.available), clears_call: check('Takes the unit off its call', t?.clears_call), needs_call: check('Only allowed while on a call', t?.needs_call), free_only: check('Not allowed while on a call', t?.free_only) }; edit(t ? 'Edit status' : 'Add status', [h('div.two', null, field('Code', f.code), field('Name', f.label), field('Color', f.color), field('Order', f.sort)), h('div', null, Object.values(k))], () => put('statuses', t, 'code', { ...Object.fromEntries(Object.entries(f).map(([n, e]) => [n, e.value])), ...Object.fromEntries(Object.entries(k).map(([n, e]) => [n, e.input.checked])) }), del('statuses', t, 'code')); };
    return [head('Statuses', 'Every time a unit changes to one of these, the time is stamped on its call.', 'Add status', () => open()), table(['Status', 'Code', 'Can be dispatched', 'Clears the call'], rows, open, (t) => [chip(t.label, t.color), t.code, t.available ? 'Yes' : '', t.clears_call ? 'Yes' : ''])];
  },
  async Commands() {
    const [rows, statuses] = await Promise.all([api('admin/commands'), api('admin/statuses')]);
    return [head('Commands', 'A command has blanks to fill in, and steps it carries out. It works the same typed or as a button.', 'Add command', () => commandEditor(null, statuses)), h('div', null, h('button', { onclick: () => transportPlace(statuses) }, 'Add transport place')), table(['Command', 'Name', 'Blanks', 'Used by', 'Button'], rows, (c) => commandEditor(c, statuses), (c) => [h('b', null, [c.code, ...c.aliases].join(', ')), c.label, c.fields.map((f) => f.label).join(', '), c.roles.map((r) => word[r]).join(', '), c.button ? 'Yes' : ''])];
  },
  async Map() {
    const [info, counties] = await Promise.all([api('map'), fetch('/counties.json').then((r) => r.json())]);
    const box = h('div.map', { style: { height: '420px', border: '1px solid var(--line)' } }), msg = h('div', { role: 'status' });
    const st = select({}, [['', 'Choose a state'], ...Object.keys(counties).map((s) => [s, s])]), co = select({}, [['', 'Choose a county']]), pad = select({ value: 5 }, [[0, 'None'], [5, '5 miles'], [15, '15 miles'], [30, '30 miles']]);
    const parts = [['streets', 'Street map'], ['addresses', 'Addresses, for checking calls'], ['satellite', 'Satellite photos (the largest and slowest)']].map(([k, l]) => Object.assign(check(l, true), { key: k }));
    let m, area = null, fips = null, busy = false;
    const setArea = () => { const c = counties[st.value]?.[co.value]; area = fips = null; if (c) { const d = pad.value / 69, k = Math.cos(c[2] * Math.PI / 180); area = [c[1] - d / k, c[2] - d, c[3] + d / k, c[4] + d]; fips = c[5]; m?.fit(area); } go.disabled = !area; };
    st.onchange = () => { co.replaceChildren(h('option', { value: '' }, 'Choose a county'), ...(counties[st.value] ?? []).map((c, i) => h('option', { value: i }, c[0]))); setArea(); }; co.onchange = pad.onchange = setArea;
    const mb = (x) => (x ? `loaded, ${Math.max(1, Math.round(x.size / 1e6)).toLocaleString()} MB` : 'not loaded');
    const watch = async () => {
      const r = await api('admin/basemap'), a = r.addresses;
      fill(msg, h('p', null, `Street map: ${mb(r.basemap)}. Satellite: ${mb(r.satellite)}. Addresses: ${a.streets ? `${a.streets.toLocaleString()} streets` : 'not loaded'}${a.houses ? `, ${a.houses.toLocaleString()} exact houses` : ''}.`), r.job.running && h('p', null, h('b', null, r.job.message)), r.job.results.map((x) => h(`p${x.includes('failed') ? '.bad' : ''}`, null, x)));
      go.disabled = r.job.running || !area; if (r.job.running) { busy = true; setTimeout(() => msg.isConnected && watch(), 1500); } else if (busy) { busy = false; m?.sync(true); }
    };
    const go = h('button.main', { disabled: true, onclick: async () => { try { await api('admin/basemap', { bbox: area, fips, parts: parts.filter((p) => p.input.checked).map((p) => p.key) }); busy = true; watch(); } catch (e) { fill(msg, h('p.bad', null, e.message)); } } }, 'Download county');
    const send = (path, accept) => h('input', { type: 'file', accept, onchange: async (ev) => { const file = ev.target.files[0]; if (!file) return; fill(msg, h('p', null, 'Uploading')); const r = await fetch(`/api/admin/${path}`, { method: 'PUT', headers: { 'x-cad': '1' }, body: file }), d = await r.json(); ev.target.value = ''; if (!r.ok) return fill(msg, h('p.bad', null, d.error)); await watch(); if (d.added) msg.append(h('p', null, `${d.added.toLocaleString()} addresses added${d.skipped ? `, ${d.skipped.toLocaleString()} rows skipped` : ''}.`)); m?.sync(true); } });
    const items = (await api('admin/map_items'));
    const open = async (i, fresh) => {
      const f = { name: inp(i.name, { required: true }), kind: inp(i.kind ?? 'place', { list: 'kinds' }), color: inp(i.color ?? '#2f7fc1', { type: 'color' }), note: h('textarea', { rows: 3, value: i.note ?? '' }) }; f.kind.setAttribute('list', 'kinds');
      edit(fresh ? 'Add to map' : 'Edit map item', [field('Name', f.name), h('div.two', null, field('Kind', f.kind), field('Color', f.color)), h('datalist', { id: 'kinds' }, ['hospital', 'station', 'hydrant', 'landing zone', 'hazard', 'road closure', 'district', 'place'].map((k) => h('option', { value: k }))), field('Notes shown when clicked', f.note)], () => put('map_items', fresh ? null : i, 'id', { ...i, ...Object.fromEntries(Object.entries(f).map(([k, e]) => [k, e.value])) }), fresh ? null : del('map_items', i, 'id'));
    };
    const tools = h('div.row'); let shape = null, pts = [];
    const idle = () => { m?.draw(null); shape = null; fill(tools, ['point', 'line', 'area'].map((s) => h('button', { onclick: () => begin(s) }, `Add ${s}`))); };
    const begin = (s) => { shape = s; pts = []; if (!m) return; m.draw((p) => { if (s === 'point') { idle(); return open({ shape: 'point', coords: p }, true); } pts.push(p); m.preview({ shape: s, coords: pts, color: '#f3b63f' }); steps(); }); steps(); };
    const steps = () => fill(tools, h('span', null, shape === 'point' ? 'Click where it goes.' : `Click each corner on the map (${pts.length} so far).`), shape !== 'point' && h('button.main', { disabled: pts.length < (shape === 'area' ? 3 : 2), onclick: () => { const i = { shape, coords: pts }; idle(); open(i, true); } }, 'Finish'), h('button.plain', { onclick: idle }, 'Stop'));
    idle(); setTimeout(async () => { m = await createMap(box, { info }); m.sync(true); }); watch();
    return [head('Map', 'Everything here is stored on this server, so it works without internet once loaded.'), h('fieldset', null, h('legend', null, 'County'), h('div.row', { style: { alignItems: 'end' } }, field('State', st), field('County', co), field('Extra around the edge', pad)), h('div', null, parts), h('div', null, go), h('details', null, h('summary', null, 'Use my own files instead'), h('div.stack', { style: { paddingTop: '10px' } }, field('Address list from the county (.csv with house number, street, latitude and longitude)', send('addresses', '.csv')), field('Street map (.pmtiles)', send('basemap', '.pmtiles')), field('Satellite photos (.pmtiles)', send('basemap?kind=satellite', '.pmtiles')))), msg), tools, box,
      items.length ? table(['Name', 'Kind', 'Shape', 'Notes'], items, (i) => open(i), (i) => [chip(i.name, i.color), i.kind, i.shape, i.note]) : h('p.soft', null, 'Hospitals, stations, hydrants, districts and closures you add show up on every screen. Typing a place name as the address of a call puts the call at that spot.')];
  },
  async Updates() {
    const line = h('p'), msg = h('p.say', { role: 'status' }), btn = h('button.main', { hidden: true, onclick: async () => { btn.disabled = true; try { await api('admin/update', {}); msg.textContent = 'Starting the update'; setTimeout(watch, 2000); } catch (e) { msg.textContent = e.message; btn.disabled = false; } } });
    const from = (await api('about')).version; let left = 100;
    // The server goes away for a few seconds while it restarts, so a failed check here is expected.
    const watch = async () => {
      if (!msg.isConnected) return;
      try { const a = await api('about'); if (a.version !== from) { msg.textContent = `Updated to version ${a.version}. Reloading.`; setTimeout(() => location.reload(), 1500); return; } const s = await api('admin/update'); if (!s.waiting && s.status.startsWith('Failed')) { msg.textContent = s.status; btn.disabled = false; return; } msg.textContent = s.status && s.status !== 'Updated' && !s.status.startsWith('Failed') ? s.status : 'Starting the update'; } catch { msg.textContent = 'Restarting'; }
      if (left-- > 0) setTimeout(watch, 3000); else { msg.textContent = 'This is taking longer than expected. Reload the page to check the version.'; btn.disabled = false; }
    };
    const s = await api('admin/update'); line.textContent = s.available ? `You have version ${s.version}. Version ${s.latest} is ready.` : s.error ? `You have version ${s.version}. ${s.error}` : `You have the newest version, ${s.version}.`;
    btn.hidden = !s.available; btn.textContent = `Update to ${s.latest}`; if (s.status.startsWith('Failed')) msg.textContent = `Last update: ${s.status}`;
    return [head('Updates', 'Updates come from GitHub. Your data is backed up first, and everyone is disconnected for a few seconds.'), line, h('div', null, btn), msg];
  },
  async Settings() {
    const s = await api('admin/settings'), a = inp(s.agency, { required: true }), m = inp(s.map_sync_seconds / 60, { type: 'number', min: 0.5, step: 0.5 }), rv = check('Addresses must verify before a call can be dispatched', s.require_verify !== false), msg = h('p.say', { role: 'status' });
    return [head('Settings', 'These apply to everyone.'), h('form.stack', { style: { maxWidth: '460px' }, onsubmit: async (e) => { e.preventDefault(); try { await api('admin/settings', { agency: a.value, map_sync_seconds: Math.round(m.value * 60), require_verify: rv.input.checked }); msg.textContent = 'Saved.'; } catch (x) { msg.textContent = x.message; } } }, field('Name shown on screens and printed records', a), field('Minutes between map checks on unit screens', m), rv, h('div', null, h('button.main', null, 'Save')), msg)];
  },
};

const PRESETS = [['unit', 'unit', 'Unit'], ['units', 'units', 'Units (one or more)'], ['call', 'call', 'Call number'], ['target', 'target', 'Unit or call number'], ['type', 'type', 'Incident type'], ['address', 'text', 'Address'], ['cross_street', 'text', 'Cross street'], ['caller', 'text', 'Caller'], ['phone', 'text', 'Phone'], ['priority', 'priority', 'Priority'], ['notes', 'text', 'Notes'], ['disposition', 'dispo', 'Dispo (from the list)'], ['comment', 'text', 'Comment'], ['reason', 'text', 'Reason'], ['destination', 'text', 'Destination'], ['mileage', 'number', 'Mileage'], ['+text', 'text', 'Something else (words)'], ['+number', 'number', 'Something else (a number)']];
const STEPS = [['set_status', 'Change the unit to'], ['preempt', 'Take the units off their call, keeping it open'], ['clear_unit', 'Clear the unit with a dispo'], ['set_dest', 'Transport the unit to'], ['end_transport', 'End the transport'], ['log', 'Write on the call'], ['assign', 'Put the units on the call as'], ['set_field', 'Change the call\'s'], ['close_call', 'Close the call'], ['reopen_call', 'Reopen the call'], ['create_call', 'Create a call (a unit creating it becomes)'], ['open_call', 'Open the call on screen'], ['search_calls', 'Search old and open calls'], ['print_call', 'Print the call'], ['unverify', 'Let an unverified address through'], ['change_call', 'Change what was filled in on the call'], ['unit_login', 'Log the units in'], ['unit_logout', 'Log the units out']];
/** The short form for the common case: one command that sends a unit to one hospital. It makes an ordinary command that can be edited later. */
function transportPlace(statuses) {
  const f = { code: inp('', { required: true, placeholder: 'TRGW' }), place: inp('', { required: true, placeholder: 'Name of the hospital' }), address: inp('', { placeholder: '1000 Hospital Dr' }) }, button = check('Show as a button', true), miles = check('Ask for starting mileage', false), moving = statuses.find((x) => x.code === 'TRN') ?? statuses.find((x) => /transport/i.test(x.label));
  edit('Add transport place', [h('div.two', null, field('Command to type', f.code), field('Place', f.place)), field('Address (optional)', f.address), h('div', null, button, miles), h('p.soft', null, 'Using it marks the unit Transporting and changes its address to this place. TRC ends the transport.')], () => {
    if (!moving) throw new Error('Add a Transporting status first, under Statuses.');
    return put('commands', null, 'id', { code: f.code.value, label: f.place.value, aliases: [], roles: ['dispatcher', 'unit'], button: button.input.checked, color: moving.color, sort: 55, active: true, fields: [{ key: 'unit', type: 'unit', label: 'Unit', required: true }, ...(miles.input.checked ? [{ key: 'mileage', type: 'number', label: 'Starting mileage', required: false }] : [])],
      actions: [{ do: 'set_status', status: moving.code }, { do: 'set_dest', text: f.place.value, address: f.address.value }, ...(miles.input.checked ? [{ do: 'log', text: 'Starting mileage {mileage}' }] : [])] });
  });
}
function commandEditor(c, statuses) {
  let fields = structuredClone(c?.fields ?? [{ key: 'unit', type: 'unit', label: 'Unit', required: true }]), steps = structuredClone(c?.actions ?? [{ do: 'set_status', status: statuses[0]?.code }]);
  const f = { code: inp(c?.code, { required: true }), label: inp(c?.label, { required: true }), aliases: inp(c?.aliases.join(', ')), color: inp(c?.color ?? '#3d5468', { type: 'color' }), sort: inp(c?.sort ?? 200, { type: 'number' }) };
  const roles = ['dispatcher', 'unit'].map((r) => Object.assign(check(word[r], c ? c.roles.includes(r) : r === 'dispatcher'), { key: r })), button = check('Show as a button', c ? c.button : true), active = check('In use', c ? c.active : true), fb = h('div.stack'), sb = h('div.stack'), example = h('p');
  const move = (arr, i) => h('button', { type: 'button', disabled: i === 0, title: 'Move up', 'aria-label': 'Move up', onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; draw(); } }, '↑'), rm = (arr, i) => h('button', { type: 'button', onclick: () => { arr.splice(i, 1); draw(); } }, 'Remove');
  const ex = () => { example.replaceChildren('Typed as: ', h('b', null, [f.code.value.toUpperCase() || 'CODE', ...fields.map((x) => (x.type === 'target' ? '[unit or .call number]' : x.type === 'call' ? '.<call number>' : x.required ? `<${x.label.toLowerCase()}>` : `[${x.label.toLowerCase()}]`))].join(' '))); };
  function draw() {
    fill(fb, fields.map((x, i) => h('div.step', null, h('input', { value: x.label, 'aria-label': 'Name of this blank', oninput: (e) => { x.label = e.target.value; ex(); } }), h('span.row', null, (() => { const k = check('Must be filled in', x.required); k.input.onchange = () => { x.required = k.input.checked; ex(); }; return k; })(), h('span.soft', null, `{${x.key}}`)), move(fields, i), rm(fields, i))),
      select({ 'aria-label': 'Add a blank', onchange: (e) => { const [k, type, label] = PRESETS.find((p) => p[0] === e.target.value); let key = k; if (k[0] === '+' || fields.some((y) => y.key === k)) { const b = k[0] === '+' ? 'extra' : k; let n = 1; while (fields.some((y) => y.key === `${b}${n}`)) n++; key = `${b}${n}`; } fields.push({ key, type, label: k[0] === '+' ? `Extra ${key.slice(5)}` : label.replace(/ \(.*/, ''), required: ['unit', 'units', 'call', 'target', 'type', 'dispo'].includes(type) }); draw(); } }, [['', 'Add a blank'], ...PRESETS.map((p) => [p[0], p[2]])]));
    fill(sb, steps.map((a, i) => h('div.step', null, select({ value: a.do, 'aria-label': 'Step', onchange: (e) => { steps[i] = { do: e.target.value, ...(['set_status', 'assign', 'create_call'].includes(e.target.value) && { status: (e.target.value === 'create_call' && statuses.find((x) => x.code === 'ONS') || statuses[0])?.code }), ...(e.target.value === 'set_field' && { field: 'priority' }) }; draw(); } }, STEPS),
      ['set_status', 'assign', 'create_call'].includes(a.do) ? select({ value: a.status, 'aria-label': 'Status', title: a.do === 'create_call' ? 'Status for a unit that creates a call' : null, onchange: (e) => { a.status = e.target.value; } }, statuses.map((s) => [s.code, s.label])) : a.do === 'set_dest' ? h('span.row', null, h('input', { value: a.text ?? '', placeholder: 'Place, or {destination}', 'aria-label': 'Place', oninput: (e) => { a.text = e.target.value; } }), h('input', { value: a.address ?? '', placeholder: 'Address (optional)', 'aria-label': 'Address of the place', oninput: (e) => { a.address = e.target.value; } })) : a.do === 'log' ? h('input', { value: a.text ?? '', placeholder: 'Transporting to {destination}', 'aria-label': 'Text to write', oninput: (e) => { a.text = e.target.value; } }) : a.do === 'set_field' ? select({ value: a.field, 'aria-label': 'What to change', onchange: (e) => { a.field = e.target.value; } }, ['priority', 'type', 'address', 'cross_street', 'caller', 'phone'].map((k) => [k, k.replace('_', ' ')])) : h('span'), move(steps, i), rm(steps, i))),
      h('div', null, h('button', { type: 'button', onclick: () => { steps.push({ do: 'log', text: '' }); draw(); } }, 'Add a step'))); ex();
  }
  f.code.oninput = ex; draw();
  edit(c ? 'Edit command' : 'Add command', [h('div.two', null, field('Command to type', f.code), field('Name on the button', f.label), field('Other codes that do the same thing', f.aliases), h('div.row', null, field('Button color', f.color), field('Order', f.sort))), h('div', null, roles, button, active),
    h('fieldset', null, h('legend', null, 'Blanks, in the order they are typed'), fb), h('fieldset', null, h('legend', null, 'What it does'), h('p.soft', null, 'Status changes are time stamped for you. To put a blank in a note, use its name in braces, like {destination}. A note is skipped if its blank was left empty.'), sb), example],
  () => put('commands', c, 'id', { code: f.code.value, label: f.label.value, aliases: f.aliases.value.split(/[\s,]+/).filter(Boolean), color: f.color.value, sort: f.sort.value, roles: roles.filter((r) => r.input.checked).map((r) => r.key), button: button.input.checked, active: active.input.checked, fields, actions: steps }), del('commands', c, 'id'));
}

let here = decodeURIComponent(location.hash.slice(1)); if (!Object.hasOwn(pages, here)) here = 'Users';
async function show() {
  fill($('nav'), Object.keys(pages).map((p) => h('button', { 'aria-current': p === here ? 'page' : null, onclick: () => { here = p; history.replaceState(null, '', `#${encodeURIComponent(p)}`); show(); } }, p)));
  const want = here;
  try { const c = await pages[want](); if (want === here) fill($('#page'), h('div.stack', null, c)); } catch (e) { fill($('#page'), h('p.bad', null, e.message)); }
}
try { const about = await api('about'); topbar($('.top'), { agency: about.agency, here: '/admin', me: await api('whoami') }); show(); } catch (e) { fill($('#page'), h('p.bad', null, e.message)); }
