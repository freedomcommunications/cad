// The command engine. Typed commands and buttons both end up in run(), so they always behave the same.
import { q, one, tx, getSettings } from './db.js';
import { verify, loaded } from './addresses.js';
import { takeDates } from './dates.js';

export class Say extends Error { constructor(m, extra) { super(m); this.extra = extra; } }                       // a message meant for the person at the screen
export const FIELD_TYPES = ['unit', 'units', 'call', 'target', 'type', 'priority', 'text', 'number'];
export const ACTIONS = ['create_call', 'assign', 'set_status', 'log', 'set_field', 'close_call', 'reopen_call', 'open_call', 'search_calls', 'print_call', 'unverify'];
const SETTABLE = ['priority', 'type', 'address', 'cross_street', 'caller', 'phone'];

/** The command word: everything up to a space or a dot, so "D .12" and "D.12" both start with D. */
export const wordOf = (line) => line.trim().split(/[\s.]+/)[0].toUpperCase();
export const formatOf = (cmd, isUnit) => [cmd.code, ...cmd.fields
  .filter((f) => !(isUnit && (f.type === 'unit' || f.type === 'call')))
  .map((f) => (f.type === 'target' ? '[unit or .call number]' : f.type === 'call' ? '.<call number>' : f.required ? `<${f.label.toLowerCase()}>` : `[${f.label.toLowerCase()}]`)), ...(looksUp(cmd) ? ['[from date]', '[to date]'] : [])].join(' ');

export async function findCall(token, c, openOnly = false) {
  const t = String(token).replace(/^[#.]/, '');
  if (/^\d{4}-\d{1,6}$/.test(t)) return one(`SELECT * FROM calls WHERE number=$1`, [t.slice(0, 5) + t.slice(5).padStart(6, '0')], c);
  if (!/^\d{1,6}$/.test(t)) return undefined;
  // A short number means the open call first, then the most recent one with that number.
  return one(`SELECT * FROM calls WHERE short=$1 ${openOnly ? "AND status<>'closed'" : ''} ORDER BY (status<>'closed') DESC, id DESC LIMIT 1`, [Number(t)], c);
}

// Searching the history has to find units that have since been retired; everything else only works on units in use.
const looksUp = (cmd) => cmd.actions.length > 0 && cmd.actions.every((a) => a.do === 'search_calls');

async function parse(line, cmd, ctx, c) {
  const isUnit = ctx.as === 'unit';
  let rest = line.trim().replace(/^[^\s.]+\s*/, '');
  if (rest.startsWith('.') && !['call', 'target'].includes(cmd.fields[0]?.type)) rest = rest.slice(1).trimStart();   // "ER.M1" is the same as "ER M1"
  const args = {};
  const units = new Set((await q(`SELECT callsign FROM units ${looksUp(cmd) ? '' : 'WHERE active'}`, [], c)).map((u) => u.callsign));
  const peek = () => /^\.?[^\s,]+/.exec(rest)?.[0];
  const eat = (t) => { rest = rest.slice(t.length).replace(/^[\s]*,?\s*/, ''); return t; };
  const bad = (m) => { throw new Say(`${m} Format: ${formatOf(cmd, isUnit)}`); };
  const lastText = cmd.fields.findLastIndex((f) => f.type === 'text');
  for (const [i, f] of cmd.fields.entries()) {
    const t = peek();
    if (f.type === 'unit' && isUnit) { if (t?.toUpperCase() === ctx.callsign) eat(t); }
    else if (f.type === 'unit') {
      if (t && units.has(t.toUpperCase())) args[f.key] = eat(t).toUpperCase();
      else if (f.required) bad(t ? `There's no unit called ${t.toUpperCase()}.` : 'Which unit?');
    } else if (f.type === 'units') {
      const list = [];
      while (peek() && units.has(peek().toUpperCase())) list.push(eat(peek()).toUpperCase());
      if (list.length) args[f.key] = list;
    } else if (f.type === 'target' && t && units.has(t.toUpperCase())) args[f.key] = eat(t).toUpperCase();
    else if (f.type === 'call' || f.type === 'target') {
      if (!t) continue;
      const context = ctx.callId;
      // ".12" always means call 12, whatever is selected.
      const marked = /^[#.]\d+$/.test(t) || /^\d{4}-\d+$/.test(t);
      if (marked) args[f.key] = eat(t);
      else if (/^\d{1,6}$/.test(t)) {
        if (units.has(t) && await findCall(t, c, true)) bad(`${t} is both a unit and a call. Type .${t} for the call.`);
        // With a call already selected, "N 2 patients" and "ADR 12 Oak Ave" are words for that call, and "PRI 1" is a priority.
        // Closing is the exception: "X 1 done" must never close whichever call happens to be selected.
        const next = cmd.fields[i + 1]?.type, closes = cmd.actions.some((a) => a.do === 'close_call');
        const more = rest.slice(t.length).trim() !== '';
        const isWords = context && !closes && (next === 'text' || ((next === 'number' || next === 'priority') && !more));
        if (!isWords) args[f.key] = eat(t);
      }
    } else if (f.type === 'text') {
      if (!rest) continue;
      const comma = rest.indexOf(',');
      const v = i === lastText && i === cmd.fields.length - 1 || comma < 0 ? rest : rest.slice(0, comma);
      args[f.key] = v.trim(); rest = rest.slice(v.length).replace(/^,\s*/, '');
    } else if (f.type === 'number') {
      if (t && /^\d+(\.\d+)?$/.test(t)) args[f.key] = eat(t);
      else if (t) bad(`${f.label} has to be a number.`);
    } else if (t) args[f.key] = eat(t);
  }
  if (rest) bad(`I don't know what "${rest}" is for.`);
  return args;
}

export const template = (s, vals) => {
  let missing = false;
  const out = s.replace(/\{(\w+)\}/g, (_, k) => { const v = vals[k]; if (v === undefined || v === '') missing = true; return v?.callsign ?? v?.number ?? v ?? ''; });
  return missing ? null : out;                          // a log line whose blank wasn't filled in is skipped
};

/** ctx: {user, as:'dispatcher'|'unit', unitId, callId}   input: {line} or {code, args}, plus ageMs/expectCall for queued ones */
export async function run(ctx, input) {
  const r = await attempt(ctx, input);
  // Tells a device working through saved updates which call its unit is on now.
  if (ctx.as === 'unit') r.callNow = (await one('SELECT call_id FROM call_units WHERE unit_id=$1 AND cleared_at IS NULL', [ctx.unitId]))?.call_id ?? null;
  return r;
}
async function attempt(ctx, input) {
  const clientId = input.clientId ? `${ctx.user.id}:${String(input.clientId).slice(0, 80)}` : null;
  const label = input.line ?? `${input.code} ${JSON.stringify(input.args ?? {})}`;
  try {
    return await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(911001)');   // one command at a time, so two dispatchers can't race
      if (clientId) {
        const seen = await one('SELECT ok, result FROM audit WHERE client_id=$1', [clientId], c);
        if (seen) return { ok: seen.ok, message: seen.result, repeat: true };
      }
      const r = await execute(ctx, input, c);
      await q('INSERT INTO audit (user_id,unit_id,client_id,input,ok,result) VALUES ($1,$2,$3,$4,true,$5)', [ctx.user.id, ctx.unitId ?? null, clientId, label.slice(0, 2000), r.message], c);
      return { ok: true, ...r };
    });
  } catch (e) {
    if (!(e instanceof Say)) throw e;
    await q('INSERT INTO audit (user_id,unit_id,client_id,input,ok,result) VALUES ($1,$2,$3,$4,false,$5) ON CONFLICT DO NOTHING', [ctx.user.id, ctx.unitId ?? null, clientId, label.slice(0, 2000), e.message]);
    return { ok: false, message: e.message, ...e.extra };
  }
}

async function execute(ctx, input, c) {
  const isUnit = ctx.as === 'unit';
  const age = Math.min(Math.max(Number(input.ageMs) || 0, 0), 12 * 3600e3);
  const { now } = await one('SELECT now() AS now', [], c);
  const at = new Date(now.getTime() - (age > 5000 ? age : 0));
  const code = String(input.line ? wordOf(input.line) : input.code ?? '').toUpperCase();
  const cmd = await one('SELECT * FROM commands WHERE active AND (code=$1 OR $1=ANY(aliases)) ORDER BY (code=$1) DESC LIMIT 1', [code], c);
  if (!cmd) throw new Say(`${code || 'That'} isn't a command. Type ? to see the list.`);
  if (!cmd.roles.includes(ctx.as)) throw new Say(`${cmd.code} can only be used by a ${cmd.roles.join(' or ')}.`);

  let self = null, selfCall = null;
  if (isUnit) {
    self = await one('SELECT * FROM units WHERE id=$1 AND active', [ctx.unitId], c);
    if (!self) throw new Say('Sign on to a unit first.');
    ctx = { ...ctx, callsign: self.callsign };
    selfCall = await one('SELECT call_id FROM call_units WHERE unit_id=$1 AND cleared_at IS NULL', [self.id], c);
    ctx.callId = selfCall?.call_id ?? null;
    if (input.expectCall !== undefined && !input.args?.target && (input.expectCall ?? null) !== ctx.callId)
      throw new Say(`${cmd.label} wasn't applied: ${self.callsign}'s call changed while this device was offline.`);
  }
  let dates = {};
  if (input.line && looksUp(cmd)) {
    const today = /^\d{4}-\d\d-\d\d$/.test(input.today ?? '') ? input.today : now.toLocaleDateString('en-CA');
    dates = takeDates(input.line, today); if (dates.error) throw new Say(`${dates.error} Try 12/1 or 12/1/2026.`);
    input = { ...input, line: dates.rest };
  }
  const raw = input.line ? await parse(input.line, cmd, ctx, c) : { ...(input.args ?? {}) };

  // Turn what was typed into real units, calls and types.
  const v = {}; let aimed = null;                     // aimed: the unit named in "M EMA1 ..."
  const fmt = () => `Format: ${formatOf(cmd, isUnit)}`;
  for (const f of cmd.fields) {
    let x = raw[f.key];
    if (typeof x === 'string') x = x.trim();
    if (f.type === 'unit') x = isUnit ? self : x && await one(`SELECT * FROM units WHERE callsign=$1 ${looksUp(cmd) ? '' : 'AND active'}`, [String(x).toUpperCase()], c);
    else if (f.type === 'units') {
      const list = [];
      for (const s of new Set([x ?? []].flat())) { const u = await one('SELECT * FROM units WHERE callsign=$1 AND active', [String(s).toUpperCase()], c); if (!u) throw new Say(`There's no unit called ${s}.`); if (isUnit && u.id !== self.id) throw new Say('You can only change your own unit.'); list.push(u); }
      x = list.length ? list : undefined;
    } else if (f.type === 'call') {
      const given = x;
      x = x ? await findCall(x, c) : ctx.callId ? await one('SELECT * FROM calls WHERE id=$1', [ctx.callId], c) : undefined;
      if (given && !x) throw new Say(`There's no call ${given}.`);
      if (isUnit && x && !(await one('SELECT 1 FROM call_units WHERE call_id=$1 AND unit_id=$2', [x.id, self.id], c))) throw new Say(`${self.callsign} isn't on call ${x.short}.`);
    } else if (f.type === 'target') {
      // Notes can go on any open call, named by its number or by a unit that's on it. With neither, it's your own or the selected call.
      const given = x;
      aimed = x ? await one('SELECT * FROM units WHERE callsign=$1 AND active', [String(x).toUpperCase()], c) : null;
      if (aimed) { x = await one('SELECT k.* FROM call_units cu JOIN calls k ON k.id=cu.call_id WHERE cu.unit_id=$1 AND cu.cleared_at IS NULL', [aimed.id], c); if (!x) throw new Say(`${aimed.callsign} isn't on a call.`); }
      else x = x ? await findCall(x, c) : ctx.callId ? await one('SELECT * FROM calls WHERE id=$1', [ctx.callId], c) : undefined;
      if (given && !x) throw new Say(`There's no unit or call ${given}.`);
      if (!x) throw new Say(`${isUnit ? "You're not on a call, so say which one." : 'Which call? Select one, or name a unit or call.'} ${fmt()}`);
      if (isUnit && x.status === 'closed' && !(await one('SELECT 1 FROM call_units WHERE call_id=$1 AND unit_id=$2', [x.id, self.id], c))) throw new Say(`Call ${x.short} is closed.`);
    } else if (f.type === 'type' && x) {
      const t = await one('SELECT * FROM incident_types WHERE code=$1 AND active', [String(x).toUpperCase()], c);
      if (!t) throw new Say(`There's no incident type ${String(x).toUpperCase()}.`);
      x = t.code;
    } else if (f.type === 'priority' && x) { if (!/^[1-9]$/.test(x)) throw new Say('Priority has to be 1 to 9.'); x = Number(x); }
    else if (f.type === 'number' && x) { if (!/^\d+(\.\d+)?$/.test(x)) throw new Say(`${f.label} has to be a number.`); }
    else if (x) x = String(x).slice(0, 4000);
    if (f.type === 'text' && !x && (dates.from || dates.to)) continue;      // dates alone list every call in that range
    if (f.required && (x === undefined || x === null || x === '')) throw new Say(f.type === 'call' ? `Which call? Select one or type its number. ${fmt()}` : `Missing: ${f.label.toLowerCase()}. ${fmt()}`);
    v[f.key] = x;
  }

  const units = cmd.fields.flatMap((f) => (f.type === 'unit' || f.type === 'units') && v[f.key] ? [v[f.key]].flat() : []);
  const callField = cmd.fields.find((f) => f.type === 'call' || f.type === 'target');
  let call = callField ? v[callField.key] : null;
  const lines = [];                                     // what gets reported back
  let openCall, printCall, search;
  const settings = await getSettings(c);
  const current = (u) => one(`SELECT cu.*, k.short, k.number FROM call_units cu JOIN calls k ON k.id=cu.call_id WHERE cu.unit_id=$1 AND cu.cleared_at IS NULL`, [u.id], c);
  const write = (callId, unitId, text, when = at) => q('INSERT INTO call_log (call_id,unit_id,user_id,at,text) VALUES ($1,$2,$3,$4,$5)', [callId, unitId, ctx.user.id, when, text], c);
  const needOpen = (k) => { if (!k) throw new Say(`Which call? ${fmt()}`); if (k.status === 'closed') throw new Say(`Call ${k.short} is closed. Reopen it first.`); return k; };
  const status = async (code) => { const s = await one('SELECT * FROM statuses WHERE code=$1', [code], c); if (!s) throw new Say(`The ${cmd.code} command points to a status that no longer exists. Fix it on the admin page.`); return s; };
  const close = async (k, disposition) => { await q(`UPDATE calls SET status='closed', closed_at=$2, disposition=$3 WHERE id=$1`, [k.id, at, disposition ?? ''], c); await write(k.id, null, `Call closed${disposition ? `: ${disposition}` : ''}`); };

  // Address checking switches itself on once an address list is loaded, and an admin can turn it off.
  const listed = await loaded(c), strict = listed && settings.require_verify !== false;
  const REASON = 'Unverified address let through';

  async function setStatus(u, s, extra) {
    const cu = await current(u);
    if (s.needs_call && !cu) throw new Say(`${u.callsign} isn't on a call, so it can't be ${s.label.toLowerCase()}.`);
    // A late report can't be stamped earlier than the assignment it belongs to.
    const when = cu && at < cu.assigned_at ? cu.assigned_at : at;
    await q('UPDATE units SET status=$2, status_at=$3 WHERE id=$1', [u.id, s.code, when], c);
    if (cu) {
      await q(`UPDATE call_units SET times = jsonb_build_object($2::text, $3::text) || times ${s.clears_call ? ', cleared_at=$4' : ''} WHERE id=$1`, [cu.id, s.code, when.toISOString(), ...(s.clears_call ? [when] : [])], c);
      await write(cu.call_id, u.id, `${s.label}${extra ? `: ${extra}` : ''}`, when);
      if (s.clears_call && !(await one('SELECT 1 FROM call_units WHERE call_id=$1 AND cleared_at IS NULL', [cu.call_id], c))) {
        const k = await one('SELECT * FROM calls WHERE id=$1', [cu.call_id], c);
        if (settings.auto_close) { await close(k, v.disposition); lines.push(`Call ${k.short} closed`); }
        else { await q(`UPDATE calls SET status='pending' WHERE id=$1`, [k.id], c); lines.push(`Call ${k.short} has no units left and is still open`); }
      }
    }
    lines.unshift(`${u.callsign} ${s.label.toLowerCase()}`);
  }

  for (const a of cmd.actions) {
    if (a.do === 'create_call') {
      if (!v.type || !v.address) throw new Say(`A new call needs a type and an address. ${fmt()}`);
      const x = input.args ?? {};                       // the call-entry form can send more than the typed command does
      const str = (k) => String(x[k] ?? '').trim().slice(0, 300);
      const reason = str('unverify'), check = await verify(v.address, { pick: x.pick, c }), good = check.state === 'yes' ? check.match : null;
      // The address has to check out before a dispatcher can send the call. Crews in the field are never held up by it.
      if (strict && !good && !reason && !isUnit) throw new Say(check.message, { needAddress: { type: v.type, address: v.address, notes: v.notes ?? '' } });
      const verified = good ? 'yes' : reason ? 'override' : listed ? 'no' : 'unchecked'; if (good) v.address = good.label;
      const num = (k) => (x[k] === '' || x[k] == null || !Number.isFinite(Number(x[k])) ? null : Number(x[k]));
      const pos = num('lat') !== null && num('lon') !== null ? [num('lon'), num('lat')] : good ? [good.lon, good.lat] : [null, null];
      const type = await one('SELECT * FROM incident_types WHERE code=$1', [v.type], c);
      const year = (await one('SELECT extract(year FROM now())::int AS y', [], c)).y;
      const { n } = await one('INSERT INTO call_counter VALUES ($1,1) ON CONFLICT (year) DO UPDATE SET n=call_counter.n+1 RETURNING n', [year], c);
      const pri = /^[1-9]$/.test(x.priority ?? '') ? Number(x.priority) : type.priority;
      call = await one(`INSERT INTO calls (number,short,type,priority,address,cross_street,lat,lon,caller,phone,created_by,created_at,verified,unverified_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [`${year}-${String(n).padStart(6, '0')}`, n, v.type, pri, v.address, str('cross_street'), pos[1], pos[0], str('caller'), str('phone'), ctx.user.id, at, verified, verified === 'override' ? reason : ''], c);
      await write(call.id, isUnit ? self.id : null, `${isUnit ? 'Call created in the field' : 'Call received'}: ${type.label}, ${v.address}`);
      if (verified === 'override') await write(call.id, null, `${REASON}: ${reason}`);
      if (v.notes) await write(call.id, isUnit ? self.id : null, v.notes);
      lines.push(`Call ${n} created`);
      if (!isUnit) openCall = call.id;
      else if (await current(self)) lines.push('waiting for dispatch, because you are still on another call');
      else {                                            // a crew that creates a call goes straight onto it
        const s = await status(a.status ?? 'ONS');
        await q('INSERT INTO call_units (call_id,unit_id,assigned_at) VALUES ($1,$2,$3)', [call.id, self.id, at], c);
        await q(`UPDATE calls SET status='active' WHERE id=$1`, [call.id], c);
        await setStatus(self, s);
      }
    } else if (a.do === 'assign') {
      needOpen(call);
      if (strict && call.verified === 'no') throw new Say(`Call ${call.short}'s address isn't verified, so it can't be dispatched. Fix the address, or use Unverify and give a reason.`, { fixAddress: call.id });
      const s = await status(a.status);
      if (!units.length) throw new Say(`Which unit? ${fmt()}`);
      for (const u of units) {
        const cu = await current(u);
        if (cu) throw new Say(cu.call_id === call.id ? `${u.callsign} is already on call ${call.short}.` : `${u.callsign} is on call ${cu.short}. Clear it first.`);
        const now_s = await status(u.status);
        if (!now_s.available) throw new Say(`${u.callsign} is ${now_s.label.toLowerCase()}. Make it available first.`);
        await q('INSERT INTO call_units (call_id,unit_id,assigned_at) VALUES ($1,$2,$3)', [call.id, u.id, at], c);
        await setStatus(u, s);
      }
      await q(`UPDATE calls SET status='active' WHERE id=$1`, [call.id], c);
      lines.push(`on call ${call.short}`);
    } else if (a.do === 'set_status') {
      const s = await status(a.status);
      if (!units.length) throw new Say(`Which unit? ${fmt()}`);
      for (const u of units) { if (!call) { const cu = await current(u); if (cu) call = await one('SELECT * FROM calls WHERE id=$1', [cu.call_id], c); } await setStatus(u, s, v.disposition || v.reason); }
    } else if (a.do === 'log') {
      const text = template(a.text ?? '', v);
      if (text === null) continue;
      const k = call ?? (units[0] && await current(units[0]).then((cu) => cu && one('SELECT * FROM calls WHERE id=$1', [cu.call_id], c)));
      if (!k) throw new Say(`${cmd.label} needs a call to write on.`);
      // Notes are allowed on closed calls; the timeline shows when they were really added.
      await write(k.id, isUnit ? self.id : units[0]?.id ?? aimed?.id ?? null, text); lines.push(`Added to call ${k.short}`);
    } else if (a.do === 'set_field') {
      needOpen(call);
      if (!SETTABLE.includes(a.field)) throw new Say(`The ${cmd.code} command is set up wrong. Fix it on the admin page.`);
      const val = v[a.field];
      if (val === undefined || val === '') continue;
      await q(`UPDATE calls SET ${a.field}=$2 WHERE id=$1`, [call.id, val], c);
      const name = a.field.replace('_', ' ');
      if (a.field === 'address') {                      // the old pin would now be wrong
        const r = await verify(val, { pick: input.args?.pick, c }), good = r.state === 'yes' ? r.match : null, state = good ? 'yes' : listed ? 'no' : 'unchecked';
        await q(`UPDATE calls SET address=$2, lat=$3, lon=$4, verified=$5, unverified_reason='' WHERE id=$1`, [call.id, good?.label ?? val, good?.lat ?? null, good?.lon ?? null, state], c);
        await write(call.id, null, `Changed address from ${call.address} to ${good?.label ?? val}`);
        lines.push(`Call ${call.short} address is now ${good?.label ?? val}${state === 'no' ? `, not verified. ${r.message}` : ''}`); continue;
      }
      await write(call.id, null, `Changed ${name} from ${call[a.field] || 'blank'} to ${val}`);
      lines.push(`Call ${call.short} ${name} is now ${val}`);
    } else if (a.do === 'close_call') {
      needOpen(call);
      const free = await one('SELECT * FROM statuses WHERE available AND clears_call ORDER BY sort LIMIT 1', [], c);
      for (const u of await q('SELECT u.* FROM units u JOIN call_units cu ON cu.unit_id=u.id WHERE cu.call_id=$1 AND cu.cleared_at IS NULL', [call.id], c)) {
        if (!free) throw new Say('No status is marked as both available and clears the call. Fix it on the admin page.');
        await q('UPDATE units SET status=$2, status_at=$3 WHERE id=$1', [u.id, free.code, at], c);
        await q('UPDATE call_units SET cleared_at=$2, times=jsonb_build_object($3::text,$4::text)||times WHERE unit_id=$1 AND cleared_at IS NULL', [u.id, at, free.code, at.toISOString()], c);
        await write(call.id, u.id, free.label);
      }
      await close(call, v.disposition); lines.push(`Call ${call.short} closed`);
    } else if (a.do === 'reopen_call') {
      if (call?.status !== 'closed') throw new Say(call ? `Call ${call.short} is already open.` : `Which call? ${fmt()}`);
      await q(`UPDATE calls SET status='pending', closed_at=NULL, disposition='', reopened=true WHERE id=$1`, [call.id], c);
      await write(call.id, null, `Call reopened (was closed${call.disposition ? `: ${call.disposition}` : ''})`);
      openCall = call.id; lines.push(`Call ${call.short} reopened`);
    } else if (a.do === 'search_calls') {
      // "IHQ 12" is a call number; "IHQ 12 Oak" is an address.
      if (!dates.from && !dates.to && /^([.#]?\d{1,6}|\d{4}-\d{1,6})$/.test(v.address ?? '')) {
        const k = await findCall(v.address, c);
        if (!k) throw new Say(`There's no call ${v.address}. To search by address, add the street name.`);
        search = { callId: k.id }; lines.push(`Call ${k.short}${k.status === 'closed' ? ', closed' : ''}`); continue;
      }
      search = { address: v.address ?? '', unit: units[0]?.callsign ?? '', from: dates.from ?? '', to: dates.to ?? '' };
      if (!search.address && !search.unit && !dates.from && !dates.to) throw new Say(`Search for what? ${fmt()}`);
      lines.push(`Calls ${[search.address && `at ${search.address}`, search.unit && `for ${search.unit}`].filter(Boolean).join(' ')}`);
    } else if (a.do === 'unverify') {
      needOpen(call); const why = v.reason || v.note; if (!why) throw new Say(`Give a reason. ${fmt()}`);
      await q(`UPDATE calls SET verified='override', unverified_reason=$2 WHERE id=$1`, [call.id, why], c);
      await write(call.id, null, `${REASON}: ${why}`); lines.push(`Call ${call.short} can be dispatched unverified`);
    } else if (a.do === 'print_call') { if (!call) throw new Say(`Which call? ${fmt()}`); printCall = call.id; lines.push(`Printing call ${call.short}`); }
    else if (a.do === 'open_call') { if (!call) throw new Say(`Which call? ${fmt()}`); openCall = call.id; }
  }
  return { message: [...new Set(lines)].join(', ') || cmd.label, openCall, printCall, search };
}
