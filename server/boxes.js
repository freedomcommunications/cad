// Boxes: which units to pick when a call is dispatched. A box covers areas drawn on the map, exact addresses and streets.
import { q } from './db.js';
import { verify, loaded, readAddress, streetKey, fits, metres } from './addresses.js';
import { Say } from './engine.js';

const keyOf = (s) => { const { base, dir, suf } = streetKey(s); return { base, dir, suf }; };
const alike = (a, b) => a.base === b.base && (!a.dir || !b.dir || a.dir === b.dir) && (!a.suf || !b.suf || a.suf === b.suf);
/** The parts of an address that matter for matching. "12 Oak St Apt 3" and "12 N. Oak Street" are both number 12 on Oak. */
function parts(text) {
  const tag = /^(.+?) \((.+)\)$/.exec(text ?? ''), plain = (tag ? tag[1] : text ?? '').trim(), a = readAddress(plain);
  return { plain: plain.toLowerCase(), tag: tag?.[2], num: a.num?.toLowerCase(), street: a.street && keyOf(a.street), cross: a.cross?.map(keyOf) };
}
function sameAddress(a, b) {
  if (a.tag && b.tag && a.tag !== b.tag) return false;
  if (a.plain === b.plain) return true;
  if (a.num && b.num) return a.num === b.num && alike(a.street, b.street);
  return !!(a.cross && b.cross) && (alike(a.cross[0], b.cross[0]) && alike(a.cross[1], b.cross[1]) || alike(a.cross[0], b.cross[1]) && alike(a.cross[1], b.cross[0]));
}
export function inside([x, y], ring) {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) odd = !odd; }
  return odd;
}
const sizeOf = (ring) => Math.abs(ring.reduce((n, [x, y], i) => { const [a, b] = ring[(i + 1) % ring.length]; return n + x * b - a * y; }, 0)) / 2;
function toLine(p, line) {                              // metres from a point to a street's line
  const k = Math.cos(p[1] * Math.PI / 180); let best = Infinity;
  for (let i = 1; i < line.length; i++) { const [ax, ay] = line[i - 1], [bx, by] = line[i], dx = (bx - ax) * k, dy = by - ay, d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((p[0] - ax) * k * dx + (p[1] - ay) * dy) / d)) : 0; best = Math.min(best, metres(p, [ax + (bx - ax) * t, ay + dy * t])); }
  return best;
}
/** How closely one part of a box fits a call, lowest first: an exact address, then a street, then an area. Among equals the smaller one wins. */
function rank(v, a, call) {
  const at = call.lat == null || call.lon == null ? null : [call.lon, call.lat];
  if (v.kind === 'address') return sameAddress(parts(v.text), a) ? [1, 0] : null;
  if (v.kind === 'area') return at && inside(at, v.coords) ? [3, sizeOf(v.coords)] : null;
  const key = keyOf(v.name), all = v.from == null, n = parseInt(a.num, 10);
  if (!(a.num ? alike(key, a.street) && (all || n >= v.from && n <= v.to) : all && a.cross?.some((x) => alike(key, x)))) return null;
  if (v.zip && at && v.lines.length && !v.lines.some((l) => toLine(at, l) < 200)) return null;      // the same street name in another town
  return [2, all ? Number.MAX_VALUE : v.to - v.from];
}
/** The box for a call, with the units it sends to this incident type. null if no box covers it. */
export function boxFor(call, boxes, units) {
  if (call.unverified_reason === 'Out of county') return null;
  const a = parts(call.address); let best = null;
  for (const b of boxes) for (const v of b.covers) { const r = rank(v, a, call); if (r && (!best || r[0] < best.r[0] || (r[0] === best.r[0] && r[1] < best.r[1]))) best = { b, r }; }
  if (!best) return null;
  const plan = best.b.plans.find((p) => p.types.includes(call.type)) ?? best.b.plans.find((p) => !p.types.length);
  return { name: best.b.name, units: (plan?.units ?? []).map((id) => units.find((u) => u.id === id)).filter(Boolean).map((u) => ({ id: u.id, callsign: u.callsign })) };
}
/** Adds a box to each call that is waiting for units. */
export async function addBoxes(calls) {
  const boxes = await q('SELECT * FROM boxes WHERE active ORDER BY id'); if (!boxes.length) return;
  const units = await q('SELECT id, callsign FROM units'), areas = boxes.some((b) => b.covers.some((v) => v.kind === 'area'));
  for (const c of calls) if (!c.units.length) { c.box = boxFor(c, boxes, units); if (!c.box && areas && c.lat == null) c.unplaced = true; }
}

// ---------- the admin page ----------
const pt = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const num = (x) => (x === '' || x == null ? null : /^\d{1,6}$/.test(x) ? Number(x) : NaN);
async function rowsFor(name) { const k = streetKey(name); return k.base ? (await q('SELECT * FROM streets WHERE base=$1 ORDER BY id', [k.base])).filter((r) => fits(k, r)) : []; }
/** What the address list knows about a street, so an admin can see they have the right one. */
export async function streetInfo(name) {
  const rows = await rowsFor(name), names = [...new Set(rows.map((r) => r.name))];
  return { listed: await loaded(), names: names.map((n) => { const mine = rows.filter((r) => r.name === n), ns = mine.flatMap((r) => [r.lfrom, r.lto, r.rfrom, r.rto]).filter((x) => x != null); return { name: n, zips: [...new Set(mine.flatMap((r) => [r.zipl, r.zipr]).filter(Boolean))].sort(), from: ns.length ? Math.min(...ns) : null, to: ns.length ? Math.max(...ns) : null, lines: mine.map((r) => r.line).slice(0, 500) }; }) };
}
async function cover(v) {
  if (v?.kind === 'area') { if (!Array.isArray(v.coords) || v.coords.length < 3 || v.coords.length > 2000 || !v.coords.every(pt)) throw new Say('Draw the area on the map first.'); return { kind: 'area', coords: v.coords }; }
  if (v?.kind === 'address') {
    if (v.text) return { kind: 'address', text: String(v.text).slice(0, 300), lat: Number.isFinite(v.lat) ? v.lat : null, lon: Number.isFinite(v.lon) ? v.lon : null };
    const r = await verify(v.address, { pick: v.pick }), good = r.state === 'yes' ? r.match : null;
    if (!good && !v.unverify && await loaded()) throw new Say(r.message);
    if (!String(v.address ?? '').trim()) throw new Say('Type the address.');
    return { kind: 'address', text: good?.label ?? String(v.address).trim().slice(0, 300), lat: good?.lat ?? null, lon: good?.lon ?? null };
  }
  if (v?.kind === 'street') {
    const name = String(v.name ?? '').trim().slice(0, 100), from = num(v.from), to = num(v.to), zip = /^\d{5}$/.test(v.zip ?? '') ? v.zip : '';
    if (!name) throw new Say('Type the street name.');
    if (/^\d+\s+\D/.test(name) && !/^\d+(st|nd|rd|th)\b/i.test(name)) throw new Say('Leave the house number out of the street name. Put it in From and To.');
    if (Number.isNaN(from) || Number.isNaN(to) || (from == null) !== (to == null)) throw new Say(`Fill in both the first and last house number for ${name}, or leave both blank for the whole street.`);
    if (from != null && from > to) throw new Say(`The first house number on ${name} is higher than the last one.`);
    let rows = await rowsFor(name); if (!rows.length && await q('SELECT 1 FROM streets LIMIT 1').then((x) => x.length)) throw new Say(`${name} isn't a street in the address list.`);
    if (zip) rows = rows.filter((r) => r.zipl === zip || r.zipr === zip);
    const touches = (r) => from == null || [[r.lfrom, r.lto], [r.rfrom, r.rto]].some(([a, b]) => a != null && b != null && Math.min(a, b) <= to && Math.max(a, b) >= from);
    return { kind: 'street', name, from, to, zip, lines: rows.filter((r) => (from == null && !zip) || r.ranged).filter(touches).map((r) => r.line).slice(0, 500) };
  }
  throw new Say('One part of the box is set up wrong.');
}
export async function shape(b, id) {
  const name = String(b.name ?? '').trim().slice(0, 60); if (!name) throw new Say('Give the box a name, like Box 12.');
  const covers = []; for (const v of Array.isArray(b.covers) ? b.covers.slice(0, 200) : []) covers.push(await cover(v));
  if (!covers.length) throw new Say('Add an area, an address or a street for this box to cover.');
  const units = new Set((await q('SELECT id FROM units')).map((u) => u.id)), types = new Set((await q('SELECT code FROM incident_types')).map((t) => t.code)), used = new Set(), plans = [];
  for (const [i, p] of (Array.isArray(b.plans) ? b.plans : []).entries()) {
    const t = [...new Set(p.types ?? [])].filter((x) => types.has(x)), u = [...new Set(p.units ?? [])].filter((x) => units.has(x));
    if (i && !t.length) throw new Say('One of the unit lists has no incident types. Add one, or remove that list.');
    const twice = t.find((x) => used.has(x)); if (twice) throw new Say(`${twice} is in two unit lists. Take it out of one.`);
    t.forEach((x) => used.add(x)); plans.push({ types: i ? t : [], units: u });
  }
  if (!plans.some((p) => p.units.length)) throw new Say('Choose at least one unit.');
  for (const o of await q('SELECT name, covers FROM boxes WHERE id<>$1 AND active', [id ?? 0])) for (const v of covers) if (v.kind === 'address' && b.active !== false && o.covers.some((x) => x.kind === 'address' && sameAddress(parts(x.text), parts(v.text)))) throw new Say(`${o.name} already covers ${v.text}.`);
  return { name, covers: JSON.stringify(covers), plans: JSON.stringify(plans), active: b.active !== false };
}
/** Keeps boxes pointing at a renamed incident type, and drops one that was deleted. */
export async function retype(from, to, c) {
  for (const b of await q('SELECT id, plans FROM boxes', [], c)) {
    if (!b.plans.some((p) => p.types.includes(from))) continue;
    const plans = b.plans.map((p) => ({ ...p, types: p.types.map((t) => (t === from ? to : t)).filter(Boolean), was: p.types.length })).filter((p) => !p.was || p.types.length).map(({ was, ...p }) => p);
    await q('UPDATE boxes SET plans=$2 WHERE id=$1', [b.id, JSON.stringify(plans)], c);
  }
}
