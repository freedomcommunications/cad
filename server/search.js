// Finding calls, for IHQ, UHQ, the recall page and the "same address" list on the call entry window.
import { q } from './db.js';

// "12 oak street" finds "12 Oak St" and "12 Oak Street", but not "112 Oak". Every word has to match the start of a word.
const SAME = [['street', 'st'], ['road', 'rd'], ['avenue', 'ave', 'av'], ['drive', 'dr'], ['lane', 'ln'], ['court', 'ct'], ['boulevard', 'blvd'], ['highway', 'hwy'], ['route', 'rt', 'rte'], ['place', 'pl'], ['circle', 'cir'], ['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w']];
const addressWords = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 12).map((w) => { const g = SAME.find((x) => x.includes(w)); return g ? `\\m(${g.join('|')})\\M` : `\\m${w}`; });
const like = (v) => `%${v.replace(/[\\%_]/g, '\\$&')}%`;

export async function search(p, me, as) {
  const w = [], a = [], get = (k) => (p.get(k) ?? '').trim().slice(0, 300);
  const add = (sql, v) => { a.push(v); w.push(sql.replaceAll('?', `$${a.length}`)); };
  if (as === 'unit') add('EXISTS (SELECT 1 FROM call_units cu WHERE cu.call_id=c.id AND cu.unit_id=?)', me.unit_id);
  if (get('q')) add(`(c.number ILIKE ? OR c.address ILIKE ? OR c.caller ILIKE ? OR c.phone ILIKE ? OR t.label ILIKE ? OR EXISTS (SELECT 1 FROM call_log l WHERE l.call_id=c.id AND l.text ILIKE ?))`, like(get('q')));
  for (const x of addressWords(get('address'))) add(`(c.address || ' ' || c.cross_street || ' ' || COALESCE(c.details->>'add_location','')) ~* ?`, x);
  if (get('callno')) { const n = get('callno').replace(/^[.#]/, ''); if (/^\d{1,6}$/.test(n)) add('c.short=?', Number(n)); else add('c.number ILIKE ?', like(n)); }
  if (get('type')) add('(lower(c.type)=lower(?) OR lower(t.label)=lower(?))', get('type'));
  if (get('caller')) add('c.caller ILIKE ?', like(get('caller')));
  if (get('phone')) { const d = get('phone').replace(/\D/g, ''); add(`regexp_replace(c.phone, '\\D', '', 'g') LIKE ?`, d ? `%${d}%` : 'none'); }
  for (const k of ['agency', 'service', 'group', 'area', 'district', 'caller_address', 'inc_name']) if (get(k)) add(`c.details->>'${k}' ILIKE ?`, like(get(k)));
  if (get('dispo')) add(`(c.disposition ILIKE ? OR c.disposition=(SELECT label FROM dispositions WHERE lower(code)=lower(?)))`, get('dispo'));
  if (/^[1-9]$/.test(get('priority'))) add('c.priority=?', Number(get('priority')));
  if (get('comment')) add('EXISTS (SELECT 1 FROM call_log l WHERE l.call_id=c.id AND l.text ILIKE ?)', like(get('comment')));
  if (get('entry_by')) add('EXISTS (SELECT 1 FROM users u WHERE u.id=c.created_by AND (u.name ILIKE ? OR u.username ILIKE ?))', like(get('entry_by')));
  if (get('disp_by')) add('EXISTS (SELECT 1 FROM call_units cu JOIN users u ON u.id=cu.assigned_by WHERE cu.call_id=c.id AND (u.name ILIKE ? OR u.username ILIKE ?))', like(get('disp_by')));
  if (get('prime')) add('(SELECT u.callsign FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE cu.call_id=c.id ORDER BY cu.assigned_at, cu.id LIMIT 1)=upper(?)', get('prime'));
  for (const k of ['lat', 'lon']) if (get(k) && Number.isFinite(Number(get(k)))) add(`abs(c.${k} - ?) < 0.005`, Number(get(k)));      // within about a quarter mile
  // Everything UHQ asks for has to be true of the same unit on the call.
  const u = [], unit = (sql, v) => { a.push(v); u.push(sql.replaceAll('?', `$${a.length}`)); };
  if (get('unit')) unit('u.callsign=upper(?)', get('unit'));
  if (get('groups')) unit('cu.grp ILIKE ?', like(get('groups'))); if (get('vehicle')) unit('cu.vehicle ILIKE ?', like(get('vehicle'))); if (get('radio')) unit('cu.radio ILIKE ?', like(get('radio')));
  if (get('operator')) unit(`EXISTS (SELECT 1 FROM jsonb_array_elements(cu.crew) m WHERE m->>'username' ILIKE ?)`, like(get('operator')));
  if (get('crew')) unit(`EXISTS (SELECT 1 FROM jsonb_array_elements(cu.crew) m WHERE m->>'name' ILIKE ?)`, like(get('crew')));
  if (u.length) w.push(`EXISTS (SELECT 1 FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE cu.call_id=c.id AND ${u.join(' AND ')})`);
  for (const [k, op] of [['from', '>='], ['to', '<']]) { const d = new Date(p.get(k) ?? NaN); if (!isNaN(d)) add(`c.created_at ${op} ?`, d); }
  return q(`SELECT c.id,c.number,c.short,c.type,t.label AS type_label,c.priority,c.address,c.status,c.disposition,c.created_at,c.closed_at,
    (SELECT string_agg(DISTINCT u.callsign, ' ') FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE cu.call_id=c.id) AS units
    FROM calls c JOIN incident_types t ON t.code=c.type ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY c.id DESC LIMIT 200`, a);
}
