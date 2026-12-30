// The address checker. It knows every street in the county, and which house numbers run along each block.
import { q, one, tx, pool } from './db.js';
import { features } from './shapefile.js';

const group = (s) => Object.fromEntries(s.trim().split(/\s*;\s*/).flatMap((g) => { const [to, ...from] = g.split(/\s+/); return [to, ...from].map((w) => [w, to]); }));
const SUFFIX = group('st street str; ave avenue av; rd road; dr drive drv; ln lane; ct court; blvd boulevard; hwy highway; pl place; cir circle; ter terrace terr; pkwy parkway pky; trl trail; tpke turnpike; sq square; aly alley; way; ext extension; xing crossing; pike; loop; run; path; pt point; plz plaza; row; walk; cv cove; rdg ridge; bnd bend; brg bridge; blf bluff; cres crescent; gln glen; grv grove; holw hollow; lndg landing; mnr manor; pass; cswy causeway; expy expressway; fwy freeway; ramp');
const DIR = group('n north; s south; e east; w west; ne northeast; nw northwest; se southeast; sw southwest');
const WORDS = group('mt mount; mtn mountain; ft fort; rte route rt; co county; st saint; hts heights; spgs springs; 1st first; 2nd second; 3rd third; 4th fourth; 5th fifth; 6th sixth; 7th seventh; 8th eighth; 9th ninth; 10th tenth');

/** "North Oak Street" and "N Oak St" both become {base: 'oak', dir: 'n', suf: 'st'}. Numbered highways get one common form. */
export function streetKey(text) {
  let t = text.toLowerCase().replace(/[.']/g, '').split(/[^a-z0-9]+/).filter(Boolean).map((w) => SUFFIX[w] ?? DIR[w] ?? WORDS[w] ?? w);
  const s = t.join(' ').replace(/^[a-z]{2} (?=state )/, '');
  const m = /^(?:(n|s|e|w) )?(state (?:rte|hwy|rd)|st (?:rte|hwy)|sr|sh|us (?:hwy|rte)|us|co (?:rd|hwy|rte)|cr|interstate|i|rte|hwy) (\d+[a-z]?)(?: (n|s|e|w|bus|byp|alt))?$/.exec(s);
  if (m) { const k = m[2], kind = /^(us)/.test(k) ? 'us' : /^c/.test(k) ? 'cr' : /^i/.test(k) ? 'i' : /^(rte|hwy)$/.test(k) ? '' : 'sr'; return { base: `#${m[3]}`, dir: m[1] ?? (DIR[m[4]] ? m[4] : ''), suf: kind }; }
  let dir = '', suf = '';
  if (t.length > 1 && Object.hasOwn(DIR, t[0])) dir = t.shift();
  if (t.length > 1 && Object.hasOwn(DIR, t.at(-1))) dir ||= t.pop();
  if (t.length > 1 && Object.hasOwn(SUFFIX, t.at(-1))) suf = t.pop();
  return { base: t.join(' '), dir, suf };
}

let bases = null;
export const forget = () => { bases = null; };
export const loaded = async (c = pool) => !!(await one('SELECT 1 FROM streets LIMIT 1', [], c)) || !!(await one('SELECT 1 FROM address_points LIMIT 1', [], c));
const close = (a, b) => { if (Math.abs(a.length - b.length) > 2) return 9; let p = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const r = [i]; for (let j = 1; j <= b.length; j++) r[j] = Math.min(p[j] + 1, r[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = r; } return p[b.length]; };
export const metres = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos(a[1] * Math.PI / 180), a[1] - b[1]) * 111320;

function along(line, f) {
  const d = line.slice(1).map((p, i) => metres(line[i], p)); let left = d.reduce((x, y) => x + y, 0) * f;
  for (let i = 0; i < d.length; i++) { if (left <= d[i] && d[i] > 0) { const k = left / d[i]; return [0, 1].map((n) => Math.round((line[i][n] + (line[i + 1][n] - line[i][n]) * k) * 1e6) / 1e6); } left -= d[i]; }
  return line.at(-1);
}
/** Is this house number on this block? Each side of the street has its own range, usually odd on one side and even on the other. */
function onBlock(n, r) {
  for (const [a, b, zip] of [[r.lfrom, r.lto, r.zipl], [r.rfrom, r.rto, r.zipr]]) {
    if (a == null || b == null || n < Math.min(a, b) || n > Math.max(a, b) || (a % 2 === b % 2 && n % 2 !== a % 2)) continue;
    return { at: along(r.line, a === b ? 0.5 : (n - a) / (b - a)), zip };
  }
  return null;
}
const nameOf = (r) => r.name;
export const fits = (k, r) => (!k.dir || r.dir === k.dir) && (!k.suf || r.suf === k.suf);

/** Every place this house number could be on the given rows, one per street name and ZIP or town. */
async function houses(num, unit, rows, c) {
  const found = new Map(), n = Number(num);
  const add = (id, r, at, where, exact) => { const key = `${nameOf(r)}|${where}`.toLowerCase(); if (!found.has(key)) found.set(key, { id, label: `${num} ${nameOf(r)}${unit}`, where, lon: at[0], lat: at[1], exact, row: r }); };
  const ks = [...new Set(rows.map((r) => r.base))]; if (!ks.length) return [];
  for (const p of await q('SELECT * FROM address_points WHERE num=$1 AND base=ANY($2)', [String(num).toLowerCase(), ks], c)) add(`p${p.id}`, p, [p.lon, p.lat], p.place, true);
  const same = (r) => `${r.base}|${r.dir}|${r.suf}`, known = [...found.values()];       // a known house beats an estimate from the same block
  if (Number.isInteger(n)) for (const r of rows) if (r.ranged) { const h = onBlock(n, r); if (h && !known.some((k) => same(k.row) === same(r) && metres([k.lon, k.lat], h.at) < 1500)) add(`s${r.id}n${n}`, r, h.at, h.zip ? `ZIP ${h.zip}` : '', false); }
  return [...found.values()];
}
const streetRows = async (list, c) => [...await q('SELECT * FROM streets WHERE base=ANY($1) ORDER BY id', [list], c), ...(await q(`SELECT DISTINCT base, dir, suf, name FROM address_points WHERE base=ANY($1)`, [list], c)).map((r) => ({ ...r, ranged: false, line: [] }))];

async function crossing(a, b, c) {
  const ka = streetKey(a), kb = streetKey(b), rows = await streetRows([ka.base, kb.base], c), A = rows.filter((r) => r.base === ka.base && fits(ka, r)), B = rows.filter((r) => r.base === kb.base && fits(kb, r)), out = [];
  if (!A.length || !B.length) return { state: 'none', message: `${!A.length ? a : b} isn't a street in the address list.`, candidates: [] };
  const at = new Map(); for (const r of A) for (const p of r.line) at.set(p.join(), r);
  for (const r of B) for (const p of r.line) { const o = at.get(p.join()); if (o && o.id !== r.id && !out.some((x) => metres([x.lon, x.lat], p) < 120)) out.push({ id: `x${p.join('_')}`, label: `${o.name} / ${r.name}`, where: r.zipl || o.zipl ? `ZIP ${r.zipl || o.zipl}` : '', lon: p[0], lat: p[1], exact: true }); }
  if (out.length === 1) return { state: 'yes', match: out[0], candidates: [] };
  return out.length ? { state: 'many', message: 'Those streets cross in more than one place. Which one?', candidates: out.slice(0, 12) } : { state: 'none', message: `${A[0].name} and ${B[0].name} don't cross.`, candidates: [] };
}

/** state: yes, many (pick one), number (street is real, number isn't), or none. pick is the id of a listed choice. */
export async function verify(text, { pick, c = pool } = {}) {
  text = String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
  // "120 Oak St (ZIP 43001)": the part in brackets was added when someone picked between two streets with the same name.
  const tag = /^(.+?) \((.+)\)$/.exec(text); let r = await look(tag ? tag[1] : text, c);
  if (tag) { const m = [r.match, ...r.candidates].find((x) => x?.where === tag[2]); if (m) r = { state: 'yes', match: { ...m, label: text }, candidates: [] }; }
  if (pick && r.state !== 'yes') { const m = r.candidates.find((x) => x.id === pick); if (m) return { state: 'yes', match: { ...m, label: m.where ? `${m.label} (${m.where})` : m.label }, candidates: [] }; }
  return r;
}
/** Splits "12 Oak St Apt 3" into its number, street and unit, or "Main St / Oak St" into two streets. */
export function readAddress(text) {
  const two = text.replace(/\b(\d+)\/(\d+)\b/g, '$1_$2').split(/\s*[/&@]\s*|\s+(?:and|at)\s+/i).map((x) => x.replace('_', '/'));
  if (two.length === 2 && two.every((x) => /[a-z]/i.test(x))) return { cross: two };
  const m = /^(\d+[a-z]?)(?:\s+\d\/\d)?\s+(.+)$/i.exec(text); if (!m) return {};
  const u = /\s+((?:apt|apartment|unit|suite|ste|lot|rm|room|bldg|fl|floor|trlr)\b\.?\s*\S+|#\s*\S+)\s*$/i.exec(m[2]);
  return { num: m[1], unit: u ? ` ${u[1]}` : '', street: u ? m[2].slice(0, u.index) : m[2] };
}
async function look(text, c) {
  if (!text) return { state: 'none', message: 'Type an address.', candidates: [] };
  const place = await one(`SELECT id, name, coords FROM map_items WHERE shape='point' AND lower(name)=lower($1) LIMIT 1`, [text], c);
  if (place) return { state: 'yes', match: { id: `m${place.id}`, label: place.name, where: 'Saved place', lon: place.coords[0], lat: place.coords[1], exact: true }, candidates: [] };
  const { cross, num, unit, street } = readAddress(text);
  if (cross) return crossing(cross[0], cross[1], c);
  if (!num) return { state: 'none', message: 'Add a house number, or a cross street like Main St / Oak St.', candidates: [] };
  const k = streetKey(street);
  const rows = await streetRows([k.base], c), good = rows.filter((r) => fits(k, r)), hits = (await houses(num, unit, good, c)).filter((h) => fits(k, h.row)), tidy = (l) => l.map(({ row, ...x }) => x);
  if (hits.length === 1) return { state: 'yes', match: tidy(hits)[0], candidates: [] };
  if (hits.length) return { state: 'many', message: 'More than one match. Which one?', candidates: tidy(hits).slice(0, 12) };
  const others = tidy(await houses(num, unit, rows, c)).slice(0, 12);
  if (others.length) return { state: 'none', message: `No ${num} ${street}. Did you mean one of these?`, candidates: others };
  if (good.length) {
    const n = good.flatMap((r) => [r.lfrom, r.lto, r.rfrom, r.rto]).filter((x) => x != null);
    return { state: 'number', message: `${good[0].name} is in the county, but there's no ${num} on it.${n.length ? ` Numbers run from ${Math.min(...n)} to ${Math.max(...n)}.` : ''}`, candidates: [] };
  }
  bases ??= (await q('SELECT DISTINCT base FROM streets UNION SELECT DISTINCT base FROM address_points', [], c)).map((x) => x.base);
  const near = k.base.length < 4 ? [] : bases.map((b) => [close(k.base, b), b]).filter(([d]) => d <= (k.base.length > 6 ? 2 : 1)).sort((x, y) => x[0] - y[0]).slice(0, 5).map(([, b]) => b);
  const like = near.length ? tidy(await houses(num, unit, await streetRows(near, c), c)).slice(0, 8) : [];
  return { state: 'none', message: like.length ? `${street} isn't in the address list. Did you mean one of these?` : `${street} isn't in the address list for this county.`, candidates: like };
}

// ---------- loading the county ----------
const CENSUS = process.env.CAD_CENSUS_URL ?? 'https://www2.census.gov/geo/tiger';
async function fetchZip(kind, fips) {
  const y = new Date().getFullYear();
  for (const year of [y, y - 1, y - 2, y - 3]) {
    const r = await fetch(`${CENSUS}/TIGER${year}/${kind}/tl_${year}_${fips}_${kind.toLowerCase()}.zip`, { signal: AbortSignal.timeout(300e3) });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status !== 404) throw new Error(`Census answered ${r.status}`);
  }
  throw new Error('no address file for this county');
}
const whole = (s) => (/^\d{1,9}$/.test(s) ? Number(s) : null);
export async function loadCounty(fips, tell) {
  if (!/^\d{5}$/.test(fips)) throw new Error('bad county');
  tell('Downloading the county address list'); const ranges = await fetchZip('ADDRFEAT', fips), roads = await fetchZip('ROADS', fips);
  tell('Loading addresses'); const rows = [];
  for (const [zip, ranged] of [[ranges, true], [roads, false]]) for (const { row, lines } of features(zip)) {
    if (!row.FULLNAME) continue; const k = streetKey(row.FULLNAME); if (!k.base) continue;
    for (const line of lines) if (line.length > 1) rows.push([row.FULLNAME, k.base, k.dir, k.suf, ranged, ...(ranged ? [whole(row.LFROMHN), whole(row.LTOHN), whole(row.RFROMHN), whole(row.RTOHN), row.ZIPL || '', row.ZIPR || ''] : [null, null, null, null, '', '']), JSON.stringify(line)]);
  }
  if (!rows.length) throw new Error('the address file was empty');
  await tx(async (c) => { await q('DELETE FROM streets', [], c); await bulk('streets', ['name', 'base', 'dir', 'suf', 'ranged', 'lfrom', 'lto', 'rfrom', 'rto', 'zipl', 'zipr', 'line'], ['text', 'text', 'text', 'text', 'bool', 'int', 'int', 'int', 'int', 'text', 'text', 'jsonb'], rows, c); });
  forget(); return new Set(rows.map((r) => r[0])).size;
}
async function bulk(table, cols, types, rows, c) {
  for (let i = 0; i < rows.length; i += 2000) { const part = rows.slice(i, i + 2000); await q(`INSERT INTO ${table} (${cols}) SELECT * FROM unnest(${types.map((t, j) => `$${j + 1}::${t}[]`)})`, cols.map((_, j) => part.map((r) => r[j])), c); }
}

/** An address list from the county itself (CSV), for exact house positions. */
export async function loadCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false; text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i <= text.length; i++) { const ch = text[i]; if (quoted) { if (ch === undefined) break; if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; } else if (ch === '"') quoted = true; else if (ch === ',' || ch === '\n' || ch === undefined) { row.push(cell.trim()); cell = ''; if (ch !== ',') { if (row.length > 1) rows.push(row); row = []; } } else cell += ch; }
  const head = (rows.shift() ?? []).map((x) => x.toLowerCase().replace(/[^a-z]/g, '')), col = (...n) => head.findIndex((x) => n.includes(x));
  const I = { num: col('number', 'housenumber', 'housenum', 'addrnum', 'addressnumber', 'addnumber', 'stnum', 'hseno', 'num'), street: col('street', 'fullname', 'streetname', 'fullstreet', 'fullstreetname', 'stname', 'road', 'fullst'), lat: col('lat', 'latitude', 'y'), lon: col('lon', 'lng', 'long', 'longitude', 'x'), city: col('city', 'town', 'municipality', 'postcomm', 'community'), zip: col('zip', 'zipcode', 'postcode', 'postalcode') };
  const missing = Object.entries({ num: 'house number', street: 'street', lat: 'latitude', lon: 'longitude' }).filter(([k]) => I[k] < 0).map(([, v]) => v);
  if (missing.length) return { error: `The first row needs column names, and these are missing: ${missing.join(', ')}.` };
  const out = []; let bad = 0;
  for (const r of rows) { const lat = Number(r[I.lat]), lon = Number(r[I.lon]), name = r[I.street] ?? '', num = (r[I.num] ?? '').toLowerCase(), k = streetKey(name); if (!num || !k.base || !r[I.lat] || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { bad++; continue; } out.push([num, name, k.base, k.dir, k.suf, r[I.city] || (r[I.zip] ? `ZIP ${r[I.zip]}` : ''), lat, lon]); }
  if (!out.length) return { error: "None of the rows could be used. Latitude and longitude have to be in degrees, like 39.96 and -83.00." };
  await tx(async (c) => { await q('DELETE FROM address_points', [], c); await bulk('address_points', ['num', 'name', 'base', 'dir', 'suf', 'place', 'lat', 'lon'], ['text', 'text', 'text', 'text', 'text', 'text', 'float8', 'float8'], out, c); });
  forget(); return { added: out.length, skipped: bad };
}
export const counts = async () => ({ streets: Number((await one('SELECT count(DISTINCT name) AS n FROM streets')).n), houses: Number((await one('SELECT count(*) AS n FROM address_points')).n) });
