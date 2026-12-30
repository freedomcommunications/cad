import pg from 'pg';
import { readFileSync } from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import * as d from './defaults.js';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', (e) => console.error('Database connection lost:', e.message));
export const q = async (sql, args, c = pool) => (await c.query(sql, args)).rows;
export const one = async (sql, args, c = pool) => (await q(sql, args, c))[0];

export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

export function hashPassword(p) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(p, salt, 32).toString('hex')}`;
}
export function checkPassword(p, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(p, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}

const addCommand = async (m, c, careful) => {
  const codes = [m[0], ...m[2]];
  if (careful && await one('SELECT 1 FROM commands WHERE code=ANY($1) OR aliases && $1', [codes], c)) return;
  await q('INSERT INTO commands (code,label,aliases,roles,fields,actions,button,color,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [...m.slice(0, 4), JSON.stringify(m[4]), JSON.stringify(m[5]), ...m.slice(6)], c);
};

export async function setup() {
  await pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  await tx(async (c) => {
    if (await one(`SELECT 1 FROM settings WHERE key='seeded'`, [], c)) {
      // 0.5: units can create calls. Done once, so an admin who turns it off keeps it off.
      if (!(await one(`SELECT 1 FROM settings WHERE key='units_create'`, [], c))) {
        await q(`UPDATE commands SET roles='{dispatcher,unit}', actions='[{"do":"create_call","status":"ONS"}]' WHERE code='NC' AND roles='{dispatcher}' AND actions='[{"do":"create_call"}]'`, [], c);
        await q(`INSERT INTO settings VALUES ('units_create','true')`, [], c);
      }
      // 0.6: the note command becomes M and takes a unit or a call. N keeps working.
      if (!(await one(`SELECT 1 FROM settings WHERE key='note_m'`, [], c))) {
        await q(`UPDATE commands SET code='M', aliases='{N,NOTE}', fields='[{"key":"target","type":"target","label":"Unit or call number","required":true},{"key":"note","type":"text","label":"Note","required":true}]'
          WHERE code='N' AND actions='[{"do":"log","text":"{note}"}]' AND NOT EXISTS (SELECT 1 FROM commands WHERE code='M' OR 'M'=ANY(aliases))`, [], c);
        await q(`INSERT INTO settings VALUES ('note_m','true')`, [], c);
      }
      // 0.7: IHQ, UHQ and PR, unless those codes are already taken.
      if (!(await one(`SELECT 1 FROM settings WHERE key='search_cmds'`, [], c))) {
        for (const m of d.commands.filter((x) => ['IHQ', 'UHQ', 'PR'].includes(x[0]))) await addCommand(m, c, true);
        await q(`INSERT INTO settings VALUES ('search_cmds','true')`, [], c);
      }
      // 0.8: IHQ with a call number replaces RC.
      if (!(await one(`SELECT 1 FROM settings WHERE key='no_rc'`, [], c))) {
        await q(`DELETE FROM commands WHERE code='RC' AND actions='[{"do":"open_call"}]'`, [], c);
        await q(`UPDATE commands SET label='Find calls by address or number', fields='[{"key":"address","type":"text","label":"Address or call number","required":true}]' WHERE code='IHQ' AND label='Search calls by address'`, [], c);
        await q(`INSERT INTO settings VALUES ('no_rc','true')`, [], c);
      }
      // 0.11: a call closes when its last unit clears. It can still be turned off under Settings.
      if (!(await one(`SELECT 1 FROM settings WHERE key='closes_itself'`, [], c))) {
        await q(`UPDATE settings SET value='true' WHERE key='auto_close'`, [], c);
        await q(`INSERT INTO settings VALUES ('closes_itself','true')`, [], c);
      }
      // 0.12: address checking.
      if (!(await one(`SELECT 1 FROM settings WHERE key='uv'`, [], c))) {
        await addCommand(d.commands.find((x) => x[0] === 'UV'), c, true);
        await q(`INSERT INTO settings VALUES ('uv','true'), ('require_verify','true') ON CONFLICT DO NOTHING`, [], c);
      }
      // 1.1: units log in and out, and Busy becomes UAD.
      if (!(await one(`SELECT 1 FROM settings WHERE key='duty'`, [], c))) {
        for (const x of ['L', 'LO']) await addCommand(d.commands.find((m) => m[0] === x), c, true);
        await q(`UPDATE commands SET code='UAD', label='UAD', aliases='{BSY}' WHERE code='BSY' AND label='Busy' AND NOT EXISTS (SELECT 1 FROM commands WHERE code='UAD' OR 'UAD'=ANY(aliases))`, [], c);
        await q(`UPDATE statuses SET label='Unable to dispatch', clears_call=false, free_only=true WHERE code='BSY' AND label='Busy'`, [], c);
        await q(`UPDATE units SET on_duty=false WHERE status='OOS' AND id NOT IN (SELECT unit_id FROM sessions WHERE unit_id IS NOT NULL)`, [], c);
        await q(`INSERT INTO settings VALUES ('duty','true')`, [], c);
      }
      // 1.2: C closes a call with a dispo from the admin's list.
      if (!(await one(`SELECT 1 FROM settings WHERE key='c_cmd'`, [], c))) {
        for (const x of d.dispositions) await q('INSERT INTO dispositions (code,label) VALUES ($1,$2) ON CONFLICT DO NOTHING', x, c);
        const m = d.commands.find((x) => x[0] === 'C');
        await q(`UPDATE commands SET code='C', aliases='{X,CLOSE}', fields=$1, button=false WHERE code='X' AND label='Close call' AND NOT EXISTS (SELECT 1 FROM commands WHERE code='C' OR 'C'=ANY(aliases))`, [JSON.stringify(m[4])], c);
        await q(`INSERT INTO settings VALUES ('c_cmd','true')`, [], c);
      }
      // 1.4: CHG changes a call. The three separate change buttons go; their typed commands still work.
      if (!(await one(`SELECT 1 FROM settings WHERE key='chg_cmd'`, [], c))) {
        await addCommand(d.commands.find((m) => m[0] === 'CHG'), c, true);
        await q(`UPDATE commands SET button=false WHERE (code,label) IN (('PRI','Change priority'),('TYP','Change type'),('ADR','Change address'))`, [], c);
        await q(`INSERT INTO settings VALUES ('chg_cmd','true')`, [], c);
      }
      // 1.0.3: transports move the unit's address, and TRC ends them.
      if (!(await one(`SELECT 1 FROM settings WHERE key='trc_cmd'`, [], c))) {
        const def = (x) => JSON.stringify(d.commands.find((m) => m[0] === x)[5]);
        await q(`UPDATE commands SET actions=$1 WHERE code='TR' AND actions @> '[{"do":"log","text":"Transporting to {destination}"}]'`, [def('TR')], c);
        await q(`UPDATE commands SET code='TRC', label='Transport complete', aliases='{TA,ARR}', actions=$1 WHERE code='TA' AND label='At destination' AND NOT EXISTS (SELECT 1 FROM commands WHERE code='TRC' OR 'TRC'=ANY(aliases))`, [def('TRC')], c);
        await q(`INSERT INTO settings VALUES ('trc_cmd','true')`, [], c);
      }
      // 1.0.3: AV is gone. C closes a call and clears its units, P takes a unit off a call, and L brings a busy unit back.
      if (!(await one(`SELECT 1 FROM settings WHERE key='p_cmd'`, [], c))) {
        const def = (x) => d.commands.find((m) => m[0] === x);
        await addCommand(def('P'), c, true);
        await q(`DELETE FROM commands WHERE code='AV' AND label='Available'`, [], c);
        await q(`UPDATE commands SET fields=$1 WHERE code='C' AND label='Close call'`, [JSON.stringify(def('C')[4])], c);
        await q(`UPDATE commands SET roles='{dispatcher,unit}' WHERE code='L' AND label='Log in unit'`, [], c);
        await q(`UPDATE statuses SET clears_call=false, free_only=true WHERE code='OOS' AND label='Out of service'`, [], c);
        await q(`UPDATE settings SET value='false' WHERE key='auto_close'`, [], c);
        await q(`INSERT INTO settings VALUES ('p_cmd','true')`, [], c);
      }
      // 1.0.3: crews get a Clear button that asks for a dispo.
      if (!(await one(`SELECT 1 FROM settings WHERE key='clr_cmd'`, [], c))) {
        await addCommand(d.commands.find((m) => m[0] === 'CLR'), c, true);
        await q(`INSERT INTO settings VALUES ('clr_cmd','true')`, [], c);
      }
      // 1.0.6: CL changes where a unit is, without changing its call.
      if (!(await one(`SELECT 1 FROM settings WHERE key='cl_cmd'`, [], c))) {
        await addCommand(d.commands.find((m) => m[0] === 'CL'), c, true);
        await q(`INSERT INTO settings VALUES ('cl_cmd','true')`, [], c);
      }
      return;
    }
    for (const s of d.statuses) await q('INSERT INTO statuses (code,label,color,available,clears_call,needs_call,sort,free_only) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [...s.slice(0, 7), !!s[7]], c);
    for (const x of d.dispositions) await q('INSERT INTO dispositions (code,label) VALUES ($1,$2)', x, c);
    for (const t of d.types) await q('INSERT INTO incident_types (code,label,priority,color) VALUES ($1,$2,$3,$4)', t, c);
    for (const m of d.commands) await addCommand(m, c);
    for (const [k, v] of Object.entries({ ...d.settings, seeded: true, units_create: true, note_m: true, search_cmds: true, no_rc: true, closes_itself: true, uv: true, duty: true, c_cmd: true, chg_cmd: true, trc_cmd: true, p_cmd: true, clr_cmd: true, cl_cmd: true })) await q('INSERT INTO settings VALUES ($1,$2)', [k, JSON.stringify(v)], c);
  });
}
export async function getSettings(c = pool) {
  return Object.fromEntries((await q('SELECT * FROM settings', [], c)).map((r) => [r.key, r.value]));
}
