import http from 'node:http';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import { q, one, pool, setup, getSettings, checkPassword, hashPassword } from './db.js';
import { run, findCall, formatOf, Say } from './engine.js';
import * as admin from './admin.js';
import * as maps from './maps.js';
import * as addresses from './addresses.js';
import * as updates from './updates.js';

// "12 oak street" finds "12 Oak St" and "12 Oak Street", but not "112 Oak". Every word has to match the start of a word.
const SAME = [['street', 'st'], ['road', 'rd'], ['avenue', 'ave', 'av'], ['drive', 'dr'], ['lane', 'ln'], ['court', 'ct'], ['boulevard', 'blvd'], ['highway', 'hwy'], ['route', 'rt', 'rte'], ['place', 'pl'], ['circle', 'cir'], ['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w']];
const addressWords = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 12).map((w) => { const g = SAME.find((x) => x.includes(w)); return g ? `\\m(${g.join('|')})\\M` : `\\m${w}`; });

const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
const PUBLIC = path.resolve(import.meta.dirname, '../public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.pbf': 'application/x-protobuf' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
class Deny extends Error { constructor(code, m) { super(m); this.code = code; } }

// ---------- sessions ----------
async function whoIs(req) {
  const token = /(?:^|;\s*)cad_sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
  if (!token) return null;
  return one(`UPDATE sessions s SET seen_at=now() FROM users u WHERE s.token=$1 AND u.id=s.user_id AND u.active AND s.seen_at > now() - interval '30 days'
    RETURNING s.token, s.unit_id, u.id, u.username, u.name, u.roles`, [sha(token)]);
}
const tries = new Map();
function throttle(key) {
  const t = tries.get(key);
  if (t && t.n >= 6 && Date.now() - t.at < 60e3) throw new Deny(429, 'Too many wrong passwords. Wait a minute and try again.');
}
const FAKE = hashPassword(randomBytes(8).toString('hex'));
async function login(req, res, b) {
  const username = String(b.username ?? '').trim().toLowerCase(), key = `${req.socket.remoteAddress} ${username}`;
  throttle(key);
  const u = await one('SELECT * FROM users WHERE username=$1 AND active', [username]);
  if (!checkPassword(String(b.password ?? ''), u?.pass ?? FAKE) || !u) {
    const t = tries.get(key); tries.set(key, { n: t && Date.now() - t.at < 60e3 ? t.n + 1 : 1, at: Date.now() });
    if (tries.size > 5000) tries.clear();
    throw new Deny(401, "That username and password don't match.");
  }
  tries.delete(key);
  const token = randomBytes(32).toString('hex');
  await q('INSERT INTO sessions (token,user_id) VALUES ($1,$2)', [sha(token), u.id]);
  res.setHeader('set-cookie', `cad_sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
  return { roles: u.roles };
}

// ---------- what each screen sees ----------
const asWho = (me, wanted) => {
  if (wanted === 'unit' && me.roles.includes('unit')) return 'unit';
  if (wanted !== 'unit' && me.roles.includes('dispatcher')) return 'dispatcher';
  throw new Deny(403, wanted === 'unit' ? "This login isn't set up for units." : 'Only dispatchers can open this.');
};
async function state(me, as) {
  const [units, calls, links, statuses, types, commands, settings] = await Promise.all([
    q(`SELECT u.id,u.callsign,u.kind,u.status,u.status_at,u.lat,u.lon,u.loc_at, (SELECT string_agg(DISTINCT x.name, ', ') FROM sessions s JOIN users x ON x.id=s.user_id WHERE s.unit_id=u.id AND s.seen_at > now() - interval '2 minutes') AS crew FROM units u WHERE active ORDER BY sort, callsign`),
    q(`SELECT c.*, EXISTS (SELECT 1 FROM call_units cu WHERE cu.call_id=c.id AND cu.cleared_at IS NOT NULL) AS worked FROM calls c WHERE status<>'closed' ORDER BY priority, created_at`),
    q(`SELECT cu.call_id, cu.unit_id FROM call_units cu WHERE cleared_at IS NULL`),
    q('SELECT * FROM statuses ORDER BY sort'), q('SELECT * FROM incident_types ORDER BY code'),
    q('SELECT * FROM commands WHERE active AND $1=ANY(roles) ORDER BY sort, code', [as]), getSettings(),
  ]);
  for (const c of calls) {
    c.units = links.filter((l) => l.call_id === c.id).map((l) => l.unit_id);
    if (as === 'unit' && !c.units.includes(me.unit_id)) { delete c.caller; delete c.phone; }   // callback details only go to units on the call
  }
  const mine = as === 'unit' ? await q(`SELECT u.id, u.callsign, u.kind, (SELECT string_agg(DISTINCT x.name, ', ') FROM sessions s JOIN users x ON x.id=s.user_id WHERE s.unit_id=u.id AND s.user_id<>$1 AND s.seen_at > now() - interval '2 minutes') AS crew FROM unit_access a JOIN units u ON u.id=a.unit_id WHERE a.user_id=$1 AND u.active ORDER BY u.sort, u.callsign`, [me.id]) : undefined;
  const rest = await mapInfo(settings);
  const waiting = as === 'unit' && !me.unit_id;           // nothing is shown until a unit is chosen
  return { now: Date.now(), me: { name: me.name, roles: me.roles, unitId: me.unit_id }, as, units: waiting ? [] : units, calls: waiting ? [] : calls, statuses, types, myUnits: mine, agency: settings.agency, map: rest,
    commands: commands.map((c) => ({ ...c, format: formatOf(c, as === 'unit') })) };
}
async function mapInfo(settings) {
  const v = await one(`SELECT count(*) AS n, COALESCE(max(updated_at), 'epoch') AS t FROM map_items`);
  return { itemsVersion: `${v.n}-${new Date(v.t).getTime()}`, basemap: maps.basemap(), satellite: maps.basemap('satellite'), checking: settings.require_verify !== false && await addresses.loaded(), center: settings.map_center, zoom: settings.map_zoom, syncSeconds: settings.map_sync_seconds };
}
async function callDetail(id, me, as) {
  const call = await one(`SELECT c.*, t.label AS type_label, u.name AS created_by_name FROM calls c JOIN incident_types t ON t.code=c.type LEFT JOIN users u ON u.id=c.created_by WHERE c.id=$1`, [id]);
  if (!call) throw new Deny(404, "That call doesn't exist.");
  const units = await q(`SELECT cu.*, u.callsign FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE call_id=$1 ORDER BY assigned_at, cu.id`, [id]);
  if (as === 'unit' && !units.some((u) => u.unit_id === me.unit_id)) throw new Deny(403, 'Your unit was not on that call.');
  const log = await q(`SELECT l.id, l.at, l.received_at, l.text, u.callsign, x.name AS by FROM call_log l LEFT JOIN units u ON u.id=l.unit_id LEFT JOIN users x ON x.id=l.user_id WHERE call_id=$1 ORDER BY l.at, l.id`, [id]);
  return { call, units, log, statuses: await q('SELECT code,label,color,sort FROM statuses ORDER BY sort') };
}
async function search(p, me, as) {
  const w = [], a = [];
  const add = (sql, v) => { a.push(v); w.push(sql.replaceAll('?', `$${a.length}`)); };
  if (as === 'unit') add('EXISTS (SELECT 1 FROM call_units cu WHERE cu.call_id=c.id AND cu.unit_id=?)', me.unit_id);
  const text = (p.get('q') ?? '').trim();
  if (text) add(`(c.number ILIKE ? OR c.address ILIKE ? OR c.caller ILIKE ? OR c.phone ILIKE ? OR t.label ILIKE ? OR EXISTS (SELECT 1 FROM call_log l WHERE l.call_id=c.id AND l.text ILIKE ?))`, `%${text.replace(/[\\%_]/g, '\\$&')}%`);
  for (const w of addressWords(p.get('address') ?? '')) add(`(c.address || ' ' || c.cross_street) ~* ?`, w);
  if (p.get('type')) add('c.type=?', p.get('type'));
  if (p.get('unit')) add('EXISTS (SELECT 1 FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE cu.call_id=c.id AND u.callsign=?)', p.get('unit'));
  for (const [k, op] of [['from', '>='], ['to', '<']]) { const d = new Date(p.get(k) ?? NaN); if (!isNaN(d)) add(`c.created_at ${op} ?`, d); }
  return q(`SELECT c.id,c.number,c.type,t.label AS type_label,c.priority,c.address,c.status,c.disposition,c.created_at,c.closed_at,
    (SELECT string_agg(DISTINCT u.callsign, ' ') FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE cu.call_id=c.id) AS units
    FROM calls c JOIN incident_types t ON t.code=c.type ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY c.id DESC LIMIT 200`, a);
}

// ---------- routes ----------
async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new Deny(415, 'Expected JSON.');
  let n = 0; const parts = [];
  for await (const p of req) { n += p.length; if (n > 1e6) throw new Deny(413, 'Too much data.'); parts.push(p); }
  try { return JSON.parse(Buffer.concat(parts) || '{}') ?? {}; } catch { throw new Deny(400, 'Bad request.'); }
}
async function api(req, res, url) {
  const [, , a, b, c] = url.pathname.split('/'), m = req.method, p = url.searchParams;
  if (m !== 'GET' && req.headers['x-cad'] !== '1') throw new Deny(403, 'Request blocked.');   // other websites can't send this header
  if (a === 'login' && m === 'POST') return login(req, res, await body(req));
  if (a === 'about') return { agency: (await getSettings()).agency, version: VERSION };
  const me = await whoIs(req);
  if (!me) throw new Deny(401, 'Sign in again.');
  if (a === 'whoami') return { name: me.name, roles: me.roles };
  if (a === 'logout' && m === 'POST') { await q('DELETE FROM sessions WHERE token=$1', [me.token]); changed(); return {}; }
  if (a === 'state') return state(me, asWho(me, p.get('as')));
  if (a === 'signon' && m === 'POST') {
    const { unitId } = await body(req);
    if (unitId != null && !(await one('SELECT 1 FROM unit_access a JOIN units u ON u.id=a.unit_id WHERE a.user_id=$1 AND a.unit_id=$2 AND u.active', [me.id, unitId]))) throw new Deny(403, "You don't have access to that unit.");
    await q('UPDATE sessions SET unit_id=$2 WHERE token=$1', [me.token, unitId ?? null]); changed(); return {};
  }
  if (a === 'command' && m === 'POST') {
    const x = await body(req), as = asWho(me, x.as);
    if (x.line != null && typeof x.line !== 'string' || x.args != null && typeof x.args !== 'object') throw new Deny(400, 'Bad request.');
    const r = await run({ user: me, as, unitId: as === 'unit' ? me.unit_id : null, callId: as === 'dispatcher' && Number.isInteger(x.callId) ? x.callId : null }, x);
    if (r.ok) changed();
    return r;
  }
  if (a === 'location' && m === 'POST') {
    const x = await body(req);
    if (!me.roles.includes('unit') || !me.unit_id || !(Math.abs(x.lat) <= 90 && Math.abs(x.lon) <= 180)) throw new Deny(400, 'Bad location.');
    await q('UPDATE units SET lat=$2, lon=$3, loc_at=now() WHERE id=$1', [me.unit_id, x.lat, x.lon]); changed(); return {};
  }
  if (a === 'verify' && m === 'GET') return { ...await addresses.verify(p.get('address')), listed: await addresses.loaded() };
  if (a === 'calls' && m === 'GET') {
    const as = asWho(me, p.get('as'));
    if (!b) return search(p, me, as);
    const id = b === 'find' ? (await findCall(p.get('n') ?? ''))?.id : Number(b);
    return callDetail(Number.isInteger(id) ? id : 0, me, as);
  }
  if (a === 'map' && m === 'GET') return { ...await mapInfo(await getSettings()), items: await admin.list('map_items') };

  if (a !== 'admin') throw new Deny(404, 'Not found.');
  if (!me.roles.includes('admin')) throw new Deny(403, 'Only admins can do that.');
  if (b === 'settings') { if (m !== 'POST') return getSettings(); const r = await admin.saveSettings(await body(req)); changed(); return r; }
  if (b === 'update') { if (m === 'POST') await updates.request(VERSION); return updates.check(VERSION); }
  if (b === 'users') { if (m === 'GET') return admin.listUsers(); if (m === 'POST') { await admin.saveUser(c ? Number(c) : null, await body(req), me); changed(); return {}; } }
  if (b === 'addresses' && m === 'PUT') {
    const parts = []; let n = 0; for await (const x of req) { n += x.length; if (n > 150e6) throw new Deny(413, 'That file is too big.'); parts.push(x); }
    const r = await addresses.loadCsv(Buffer.concat(parts).toString('utf8')); if (r.error) throw new Say(r.error); changed(); return r;
  }
  if (b === 'basemap') {
    if (m === 'GET') return { job: maps.job, basemap: maps.basemap(), satellite: maps.basemap('satellite'), addresses: await addresses.counts() };
    if (m === 'PUT') { await maps.upload(req, p.get('kind') === 'satellite' ? 'satellite' : 'basemap'); changed(); return {}; }
    if (m === 'POST') {
      const x = await body(req);
      const [w, so, e, n] = Array.isArray(x.bbox) ? x.bbox : [];
      maps.loadCounty(x, async () => { await admin.saveSettings({ map_center: [(w + e) / 2, (so + n) / 2], map_zoom: Math.max(3, Math.min(13, Math.log2(360 / Math.max(e - w, (n - so) * 1.3)) + 0.6)) }); changed(); });
      return {};
    }
  }
  if (b && admin.isTable(b)) {
    const key = c === undefined ? null : ['units', 'map_items', 'commands'].includes(b) ? Number(c) : decodeURIComponent(c);
    if (m === 'GET') return admin.list(b);
    const r = m === 'POST' ? await admin.save(b, key, await body(req)) : m === 'DELETE' && key != null ? await admin.remove(b, key) : null;
    changed(); return r ?? {};
  }
  throw new Deny(404, 'Not found.');
}

const PAGES = { '/': 'login.html', '/dispatch': 'dispatch.html', '/unit': 'unit.html', '/signon': 'signon.html', '/admin': 'admin.html', '/recall': 'recall.html', '/print': 'print.html' };
async function file(req, res, url) {
  let rel; try { rel = PAGES[url.pathname] ?? decodeURIComponent(url.pathname).slice(1); } catch { rel = ''; }
  const full = path.resolve(PUBLIC, rel);
  if (!full.startsWith(PUBLIC + path.sep)) return res.writeHead(404).end();
  try {
    const data = await readFile(full), tag = `"${sha(data).slice(0, 20)}"`;
    const head = { 'content-type': TYPES[path.extname(full)] ?? 'application/octet-stream', etag: tag, 'cache-control': 'no-cache' };
    if (req.headers['if-none-match'] === tag) return res.writeHead(304, head).end();
    res.writeHead(200, head).end(data);
  } catch { res.writeHead(404).end('Not found'); }
}
const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://x');
    const kind = /^\/maps\/(basemap|satellite)\.pmtiles$/.exec(url.pathname)?.[1];
    if (kind) { if (!(await whoIs(req))) throw new Deny(401, 'Sign in again.'); return maps.send(req, res, kind); }
    if (!url.pathname.startsWith('/api/')) return await file(req, res, url);
    const out = await api(req, res, url);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(out));
  } catch (e) {
    const code = e instanceof Deny ? e.code : e instanceof Say ? 400 : 500;
    if (code === 500) console.error(e);
    if (res.headersSent) return res.destroy();
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ error: code === 500 ? 'Something went wrong on the server. Try again.' : e.message }));
  }
});

// ---------- live updates: a nudge goes out, and each screen fetches what it's allowed to see ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
server.on('upgrade', async (req, sock, head) => {
  sock.on('error', () => {});
  try {
    const sameSite = req.headers.origin && new URL(req.headers.origin).host === req.headers.host;
    if (req.url !== '/live' || !sameSite || !(await whoIs(req))) return sock.destroy();
    wss.handleUpgrade(req, sock, head, (ws) => { ws.alive = true; ws.on('pong', () => { ws.alive = true; }); ws.on('error', () => {}); });
  } catch { sock.destroy(); }
});
let timer;
function changed() { clearTimeout(timer); timer = setTimeout(() => wss.clients.forEach((w) => w.readyState === 1 && w.send('changed')), 40); }
setInterval(() => wss.clients.forEach((w) => { if (!w.alive) return w.terminate(); w.alive = false; w.ping(); }), 20e3).unref();

await setup();
if (process.argv[2] === 'add-admin') {                  // used by the installer; the password comes in on stdin
  let pass = ''; for await (const d of process.stdin) pass += d;
  const name = process.argv[3].toLowerCase(); pass = pass.replace(/\r?\n$/, '');
  if (pass.length < 8) { console.error('The password needs at least 8 characters.'); process.exit(1); }
  await q(`INSERT INTO users (username,name,pass,roles) VALUES ($1,$1,$2,'{admin,dispatcher}') ON CONFLICT (username) DO UPDATE SET pass=$2, active=true, roles=ARRAY(SELECT DISTINCT unnest(users.roles || '{admin}'::text[]))`, [name, hashPassword(pass)]);
  console.log(`Admin login "${name}" is ready.`);
  process.exit(0);
}
const port = Number(process.env.PORT ?? 8800);
server.listen(port, () => console.log(`Advanced CAD ${VERSION} is running on port ${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { wss.clients.forEach((w) => w.terminate()); server.close(); pool.end().finally(() => process.exit(0)); });
