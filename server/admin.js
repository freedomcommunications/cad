import { q, one, tx, hashPassword, getSettings } from './db.js';
import { Say, FIELD_TYPES, ACTIONS } from './engine.js';
import * as boxes from './boxes.js';

const need = (v, what) => { const s = String(v ?? '').trim(); if (!s) throw new Say(`${what} is needed.`); return s.slice(0, 500); };
const code = (v, what) => { const s = need(v, what).toUpperCase(); if (!/^[A-Z0-9-]{1,16}$/.test(s)) throw new Say(`${what} can only use letters, numbers and dashes, with no spaces.`); return s; };
const color = (v) => (/^#[0-9a-f]{6}$/i.test(v ?? '') ? v : '#5b7083');
const int = (v, d) => (Number.isInteger(Number(v)) && v !== '' && v != null ? Number(v) : d);
const ROLES = ['admin', 'dispatcher', 'unit'];

const tables = {
  units: { key: 'id', order: 'sort, callsign', shape: (b) => ({ callsign: code(String(b.callsign ?? '').replace(/\s+/g, ''), 'Callsign'), kind: String(b.kind ?? '').slice(0, 60), grp: String(b.grp ?? '').trim().slice(0, 60), vehicle: String(b.vehicle ?? '').trim().slice(0, 60), radio: String(b.radio ?? '').trim().slice(0, 60), active: b.active !== false, sort: int(b.sort, 100) }) },
  incident_types: { key: 'code', order: 'code', shape: (b) => ({ code: code(b.code, 'Code'), label: need(b.label, 'Name'), priority: Math.min(9, Math.max(1, int(b.priority, 3))), color: color(b.color), active: b.active !== false }) },
  dispositions: { key: 'code', order: 'label', shape: (b) => ({ code: code(b.code, 'Code'), label: need(b.label, 'Name'), active: b.active !== false }) },
  statuses: { key: 'code', order: 'sort, code', shape: (b) => ({ code: code(b.code, 'Code'), label: need(b.label, 'Name'), color: color(b.color), available: !!b.available, clears_call: !!b.clears_call, needs_call: !!b.needs_call && !b.clears_call, free_only: !!b.free_only && !b.needs_call && !b.clears_call, sort: int(b.sort, 100) }) },
  map_items: { key: 'id', order: 'name', shape: (b) => {
    const pt = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
    const min = { point: 0, line: 2, area: 3 }[b.shape];
    if (min === undefined || !(b.shape === 'point' ? pt(b.coords) : Array.isArray(b.coords) && b.coords.length >= min && b.coords.length < 5000 && b.coords.every(pt))) throw new Say('Draw it on the map first.');
    return { name: need(b.name, 'Name'), kind: String(b.kind || 'place').slice(0, 40), shape: b.shape, coords: JSON.stringify(b.coords), color: color(b.color), note: String(b.note ?? '').slice(0, 1000), updated_at: new Date() };
  } },
  boxes: { key: 'id', order: 'name', shape: (b, id) => boxes.shape(b, id) },
  commands: { key: 'id', order: 'sort, code', shape: async (b) => {
    const c = code(b.code, 'Command').replace(/-/g, '');
    const aliases = [...new Set((b.aliases ?? []).map((a) => String(a).trim().toUpperCase()).filter((a) => /^[A-Z0-9]+$/.test(a) && a !== c))];
    const clash = await one('SELECT code FROM commands WHERE id<>$1 AND (code=ANY($2) OR aliases && $2)', [int(b.id, 0), [c, ...aliases]]);
    if (clash) throw new Say(`${clash.code} already uses one of those codes.`);
    const roles = (b.roles ?? []).filter((r) => r === 'dispatcher' || r === 'unit');
    if (!roles.length) throw new Say('Choose who can use this command.');
    const seen = new Set();
    const fields = (b.fields ?? []).map((f) => {
      if (!FIELD_TYPES.includes(f.type) || !/^\w{1,30}$/.test(f.key)) throw new Say('One of the blanks is set up wrong.');
      if (seen.has(f.key)) throw new Say(`There are two blanks called "${f.label}". Rename one.`);
      seen.add(f.key);
      return { key: f.key, type: f.type, label: need(f.label, 'Every blank needs a name, so a name'), required: !!f.required };
    });
    const has = (t) => fields.some((f) => t.includes(f.type));
    const statuses = new Set((await q('SELECT code FROM statuses')).map((s) => s.code));
    const actions = [];
    for (const a of b.actions ?? []) {
      if (!ACTIONS.includes(a.do)) throw new Say('One of the steps is set up wrong.');
      if (['assign', 'set_status'].includes(a.do)) {
        if (!statuses.has(a.status)) throw new Say('Choose which status the unit should change to.');
        if (!has(['unit', 'units'])) throw new Say('This command changes a unit, so add a Unit blank.');
      }
      if (['assign', 'set_field', 'close_call', 'reopen_call', 'open_call', 'print_call', 'unverify'].includes(a.do) && !has(['call', 'target'])) throw new Say('This command works on a call, so add a Call number blank.');
      if (a.do === 'create_call' && !statuses.has(a.status)) throw new Say('Choose the status for a unit that creates a call.');
      if (a.do === 'create_call' && !(seen.has('type') && seen.has('address'))) throw new Say('A command that creates a call needs Incident type and Address blanks.');
      if (['search_calls', 'print_call'].includes(a.do) && roles.includes('unit')) throw new Say('Searching and printing only work on the dispatch screen, so untick Unit.');
      if (a.do === 'search_calls' && !(seen.has('address') || seen.has('unit'))) throw new Say('A search needs an Address or Unit blank.');
      if (['unit_login', 'unit_logout', 'preempt', 'clear_unit'].includes(a.do) && !has(['unit', 'units'])) throw new Say('Logging a unit in or out needs a Unit blank.');
      if (['unit_logout', 'preempt'].includes(a.do) && roles.includes('unit')) throw new Say('Only dispatch can log units out or preempt them, so untick Unit.');
      if (a.do === 'change_call' && !has(['call', 'target'])) throw new Say('Changing a call needs a Call number blank, or a Unit or call number blank.');
      if (a.do === 'change_call' && roles.includes('unit')) throw new Say('Changing calls only works on the dispatch screen, so untick Unit.');
      if (a.do === 'set_place' && !(has(['unit', 'units']) && fields.some((f) => f.key === 'location' && f.type === 'text'))) throw new Say('Changing a location needs a Unit blank and a Location blank.');
      if (['set_dest', 'end_transport'].includes(a.do) && !has(['unit', 'units'])) throw new Say('A transport needs a Unit blank.');
      if (a.do === 'set_dest') {
        need(a.text, 'The place to transport to');
        const odd = [...a.text.matchAll(/\{(\w+)\}/g)].find((m) => !seen.has(m[1])); if (odd) throw new Say(`The place uses {${odd[1]}}, but there's no blank with that name.`);
      }
      if (a.do === 'clear_unit' && !fields.some((f) => f.key === 'disposition' && f.type === 'dispo' && f.required)) throw new Say('Clearing with a dispo needs a Dispo blank that must be filled in.');
      if (a.do === 'unverify' && !seen.has('reason') && !seen.has('note')) throw new Say('Unverifying needs a Reason blank.');
      if (a.do === 'set_field' && !seen.has(a.field)) throw new Say(`Add a blank for the ${String(a.field).replace('_', ' ')} it should change.`);
      if (a.do === 'log') {
        need(a.text, 'The note text');
        const unknown = [...a.text.matchAll(/\{(\w+)\}/g)].find((m) => !seen.has(m[1]));
        if (unknown) throw new Say(`The note uses {${unknown[1]}}, but there's no blank with that name.`);
        if (!has(['unit', 'units', 'call', 'target'])) throw new Say('A note needs a Unit or Call number blank, so it knows which call to go on.');
      }
      actions.push({ do: a.do, ...(a.status && { status: a.status }), ...(a.text && { text: a.text.slice(0, 1000) }), ...(a.field && { field: a.field }), ...(a.do === 'set_dest' && a.address && { address: String(a.address).trim().slice(0, 300) }) });
    }
    if (!actions.length) throw new Say('Add at least one step, so the command does something.');
    return { code: c, label: need(b.label, 'Name'), aliases, roles, fields: JSON.stringify(fields), actions: JSON.stringify(actions), button: !!b.button, color: color(b.color), sort: int(b.sort, 100), active: b.active !== false };
  } },
};

export const isTable = (t) => Object.hasOwn(tables, t);
/** Sets which people may sign on to a unit. Anyone taken off is signed off it right away. */
async function setAccess(unitId, users) {
  await tx(async (c) => {
    await q('DELETE FROM unit_access WHERE unit_id=$1', [unitId], c);
    await q(`INSERT INTO unit_access SELECT id, $1 FROM users WHERE id=ANY($2::int[]) AND 'unit'=ANY(roles)`, [unitId, users.filter(Number.isInteger)], c);
    await q('UPDATE sessions SET unit_id=NULL WHERE unit_id=$1 AND user_id NOT IN (SELECT user_id FROM unit_access WHERE unit_id=$1)', [unitId], c);
  });
}
export async function save(t, key, body) {
  const r = await saveRow(t, key, body);
  if (t === 'units' && r && Array.isArray(body.users)) await setAccess(r.id, body.users);
  return r;
}
export async function list(t) { return q(`SELECT * FROM ${t} ORDER BY ${tables[t].order}`); }

async function saveRow(t, key, body) {
  const T = tables[t];
  const row = await T.shape({ ...body, ...(t === 'commands' && { id: key }) }, key);
  const cols = Object.keys(row), vals = Object.values(row);
  try {
    if (key == null) {
      if (t === 'units') { const s = await one('SELECT code FROM statuses WHERE clears_call AND NOT available ORDER BY sort DESC LIMIT 1') ?? await one('SELECT code FROM statuses ORDER BY sort DESC LIMIT 1'); cols.push('status', 'on_duty'); vals.push(s.code, false); }
      return await one(`INSERT INTO ${t} (${cols}) VALUES (${cols.map((_, i) => `$${i + 1}`)}) RETURNING *`, vals);
    }
    if (t === 'units' && !row.active && await one('SELECT 1 FROM call_units WHERE unit_id=$1 AND cleared_at IS NULL', [key])) throw new Say('That unit is on a call. Preempt it first.');
    if (t === 'statuses' && row.code !== key) {         // keep commands pointing at a renamed status
      return await tx(async (c) => {
        const r = await one(`UPDATE statuses SET ${cols.map((k, i) => `${k}=$${i + 1}`)} WHERE code=$${cols.length + 1} RETURNING *`, [...vals, key], c);
        for (const m of await q('SELECT id, actions FROM commands', [], c)) await q('UPDATE commands SET actions=$2 WHERE id=$1', [m.id, JSON.stringify(m.actions.map((a) => (a.status === key ? { ...a, status: row.code } : a)))], c);
        return r;
      });
    }
    if (t === 'incident_types' && row.code !== key) return await tx(async (c) => { const r = await one(`UPDATE incident_types SET ${cols.map((k, i) => `${k}=$${i + 1}`)} WHERE code=$${cols.length + 1} RETURNING *`, [...vals, key], c); await boxes.retype(key, row.code, c); return r; });
    return await one(`UPDATE ${t} SET ${cols.map((k, i) => `${k}=$${i + 1}`)} WHERE ${T.key}=$${cols.length + 1} RETURNING *`, [...vals, key]);
  } catch (e) { if (e.code === '23505') throw new Say('That code or name is already used.'); throw e; }
}

export async function remove(t, key) {
  if (t === 'statuses') { const u = (await q('SELECT code, actions FROM commands')).filter((m) => m.actions.some((a) => a.status === key)); if (u.length) throw new Say(`The ${u.map((m) => m.code).join(', ')} command uses this status. Change that first.`); }
  try { await tx(async (c) => { await q(`DELETE FROM ${t} WHERE ${tables[t].key}=$1`, [key], c); if (t === 'incident_types') await boxes.retype(key, null, c); }); } catch (e) {
    if (e.code === '23503') throw new Say("This is used by past calls or units, so it can't be deleted. Turn it off instead.");
    throw e;
  }
}

export const listUsers = () => q(`SELECT u.id, u.username, u.name, u.roles, u.active, COALESCE(array_agg(a.unit_id) FILTER (WHERE a.unit_id IS NOT NULL), '{}') AS units FROM users u LEFT JOIN unit_access a ON a.user_id=u.id GROUP BY u.id ORDER BY u.name`);

export async function saveUser(id, b, me) {
  const username = need(b.username, 'Username').toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw new Say('Usernames can use letters, numbers, dots and dashes, with no spaces.');
  const roles = ROLES.filter((r) => (b.roles ?? []).includes(r));
  if (!roles.length) throw new Say('Choose at least one role.');
  if (id == null && !b.password) throw new Say('A password is needed.');
  if (b.password && b.password.length < 8) throw new Say('Use a password of at least 8 characters.');
  const active = b.active !== false;
  if (id === me.id && (!roles.includes('admin') || !active)) throw new Say("You can't remove your own admin access.");
  try {
    await tx(async (c) => {
      const name = String(b.name || username).slice(0, 100);
      if (id == null) id = (await one('INSERT INTO users (username,name,pass,roles,active) VALUES ($1,$2,$3,$4,$5) RETURNING id', [username, name, hashPassword(b.password), roles, active], c)).id;
      else await q('UPDATE users SET username=$2,name=$3,roles=$4,active=$5 WHERE id=$1', [id, username, name, roles, active], c);
      if (b.password) await q('UPDATE users SET pass=$2 WHERE id=$1', [id, hashPassword(b.password)], c);
      await q('DELETE FROM unit_access WHERE user_id=$1', [id], c);
      if (roles.includes('unit')) for (const u of new Set(b.units ?? [])) await q('INSERT INTO unit_access VALUES ($1,$2)', [id, u], c);
      // Losing access, or a new password, signs that person out everywhere.
      if (id !== me.id && (!active || b.password)) await q('DELETE FROM sessions WHERE user_id=$1', [id], c);
      await q('UPDATE sessions s SET unit_id=NULL WHERE user_id=$1 AND NOT EXISTS (SELECT 1 FROM unit_access a WHERE a.user_id=s.user_id AND a.unit_id=s.unit_id)', [id], c);
    });
  } catch (e) { if (e.code === '23505') throw new Say('That username is taken.'); throw e; }
}

export async function saveSettings(b) {
  const s = {};
  if ('agency' in b) s.agency = need(b.agency, 'Name');
  if ('auto_close' in b) s.auto_close = !!b.auto_close;
  if ('require_verify' in b) s.require_verify = !!b.require_verify;
  if ('map_sync_seconds' in b) s.map_sync_seconds = Math.min(86400, Math.max(30, int(b.map_sync_seconds, 300)));
  if (Array.isArray(b.map_center) && b.map_center.length === 2 && b.map_center.every(Number.isFinite)) s.map_center = b.map_center;
  if (Number.isFinite(b.map_zoom)) s.map_zoom = b.map_zoom;
  for (const [k, v] of Object.entries(s)) await q('INSERT INTO settings VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, JSON.stringify(v)]);
  return getSettings();
}
