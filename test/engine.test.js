// Runs against a real, throwaway database: TEST_DATABASE_URL must point to one with "test" in its name.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
if (!/test/.test(process.env.TEST_DATABASE_URL ?? '')) throw new Error('Set TEST_DATABASE_URL to a throwaway test database');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { q, one, pool, setup, hashPassword } = await import('../server/db.js');
const { run } = await import('../server/engine.js');
let D, U, M1, E1;
before(async () => {
  await q('DROP SCHEMA public CASCADE'); await q('CREATE SCHEMA public'); await setup(); await setup();
  // An admin can still make a command that clears a unit. Many tests use one, called AV, to reset between steps.
  await q(`INSERT INTO commands (code,label,roles,fields,actions) VALUES ('AV','Clear','{dispatcher,unit}','[{"key":"unit","type":"unit","label":"Unit","required":true},{"key":"disposition","type":"text","label":"Disposition","required":false}]','[{"do":"set_status","status":"AV"}]')`);
  const u = await one(`INSERT INTO users (username,name,pass) VALUES ('t','Tess',$1) RETURNING *`, [hashPassword('password1')]);
  for (const c of ['M1', 'E1', '7']) await q(`INSERT INTO units (callsign,status) VALUES ($1,'AV')`, [c]);
  [M1, E1] = await q('SELECT * FROM units ORDER BY id');
  await q(`INSERT INTO dispositions VALUES ('DONE','Done')`);
  D = (line, callId) => run({ user: u, as: 'dispatcher', callId }, typeof line === 'string' ? { line } : line);
  U = (line, x = {}, unit = M1) => run({ user: u, as: 'unit', unitId: unit.id }, { line, ...x });
});
after(() => pool.end());
const ok = (r) => { assert.equal(r.ok, true, r.message); return r; };
const no = (r, re) => { assert.equal(r.ok, false, 'should have been refused'); assert.match(r.message, re); };

test('a full run stamps every time by itself', async () => {
  ok(await D('nc med 100 Main St, chest pain, 2 patients'));
  const c = await one('SELECT * FROM calls'); assert.equal(c.address, '100 Main St'); assert.equal(c.priority, 2);
  ok(await D('D 1 M1 E1')); ok(await D('ER M1')); ok(await U('OS')); ok(await U('TR General Hospital, 1200')); ok(await U('TA 1207'));
  const r = ok(await U('AV')); assert.doesNotMatch(r.message, /no units left/);
  const cu = await one('SELECT * FROM call_units WHERE unit_id=$1', [M1.id]);
  assert.deepEqual(Object.keys(cu.times).sort(), ['ARR', 'AV', 'DSP', 'ENR', 'ONS', 'TRN']); assert.ok(cu.cleared_at);
  const log = (await q('SELECT text FROM call_log ORDER BY id')).map((l) => l.text);
  for (const t of ['chest pain, 2 patients', 'Transporting to General Hospital', 'Starting mileage 1200', 'Ending mileage 1207']) assert.ok(log.includes(t), t);
  assert.match(ok(await D('AV E1')).message, /back in Pending dispatch/);
  ok(await D('X 1 Transported')); assert.equal((await one('SELECT status FROM calls')).status, 'closed');
});
test('the timeline cannot be edited', async () => { await assert.rejects(q(`UPDATE call_log SET text='x'`), /cannot be changed/); await assert.rejects(q('DELETE FROM call_log'), /cannot be changed/); });
test('mistakes are explained, not guessed at', async () => {
  no(await D('ZZ'), /isn't a command/); no(await D('ER'), /Which unit\? Format: ER <unit>/); no(await D('ER M9'), /no unit called M9/); no(await D('OS M1'), /isn't on a call/);
  no(await D('D 1 M1'), /closed/); no(await D('NC MED'), /Missing: address/); no(await U('X 1 done'), /only be used by a dispatcher/); no(await D('D 99 M1'), /no call 99/);
});
test('a note starting with a number goes on the selected call', async () => {
  ok(await D('NC MVA 5th / Oak')); ok(await D('NC FIRE 9 Elm'));   // calls 2 and 3
  const c3 = await one('SELECT id FROM calls WHERE short=3');
  assert.match(ok(await D('N 2 patients trapped', c3.id)).message, /call 3/); assert.match(ok(await D('N #2 lane blocked', c3.id)).message, /call 2/);
  assert.equal((await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text, 'lane blocked');
});
test('a unit cannot be on two calls, and a failed dispatch changes nothing', async () => {
  ok(await D('D 2 M1')); no(await D('D 3 E1 M1'), /M1 is on call 2/);
  assert.equal((await one('SELECT status FROM units WHERE id=$1', [E1.id])).status, 'AV');
  assert.equal((await one('SELECT status FROM calls WHERE short=3')).status, 'pending');
});
test('late reports keep the time they really happened, once', async () => {
  const c2 = await one('SELECT id FROM calls WHERE short=2');
  await q(`UPDATE call_units SET assigned_at=now()-interval '1 hour' WHERE unit_id=$1 AND cleared_at IS NULL`, [M1.id]);
  const x = { ageMs: 600e3, clientId: 'abc', expectCall: c2.id };
  ok(await U('ER', x)); assert.equal((await U('ER', x)).repeat, true);
  const l = await q(`SELECT extract(epoch FROM received_at-at)::int AS late FROM call_log WHERE text='Enroute' AND call_id=$1`, [c2.id]);
  assert.equal(l.length, 1); assert.ok(Math.abs(l[0].late - 600) < 3);
  no(await U('OS', { ageMs: 60e3, expectCall: 999 }), /changed while this device was offline/);
});
test('a unit cannot act for another unit or on another call', async () => {
  const r = await U('ER E1'); assert.equal(r.ok, false); assert.match(ok(await U('M #3 hello')).message, /call 3/);
});
test('a unit number that is also a call number is not guessed', async () => { for (let i = 0; i < 4; i++) ok(await D('NC OTHER test')); no(await D('D 7 7'), /both a unit and a call/); ok(await D('D #7 7')); });
test('racing dispatchers: only one wins', async () => {
  const r = await Promise.all([D('D 3 E1'), D('D 4 E1')]); assert.equal(r.filter((x) => x.ok).length, 1);
});
test('custom commands work', async () => {
  await q(`INSERT INTO commands (code,label,fields,actions) VALUES ('HOSP','Hospital notified','[{"key":"unit","type":"unit","label":"Unit","required":true},{"key":"destination","type":"text","label":"Hospital","required":true}]','[{"do":"log","text":"{unit} notified {destination}"}]')`);
  ok(await D('HOSP M1 Mercy')); assert.equal((await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text, 'M1 notified Mercy');
});
test('a typed call number beats the selected call when closing or changing priority', async () => {
  ok(await D('NC OTHER a')); ok(await D('NC OTHER b')); const [b, a] = await q('SELECT id, short FROM calls ORDER BY id DESC LIMIT 2');
  ok(await D(`X ${a.short} Done`, b.id)); const r = await q('SELECT status, disposition FROM calls WHERE id=ANY($1) ORDER BY id', [[a.id, b.id]]);
  assert.deepEqual(r.map((x) => x.status), ['closed', 'pending']); assert.equal(r[0].disposition, 'Done');
  ok(await D('PRI 1', b.id)); ok(await D('ADR 12 Oak Ave', b.id)); const k = await one('SELECT * FROM calls WHERE id=$1', [b.id]); assert.equal(k.priority, 1); assert.equal(k.address, '12 Oak Ave');
});
test('dotted call numbers: D .12 M1 and D.12 M1', async () => {
  await q(`UPDATE units SET status='AV'`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL');
  ok(await D('NC OTHER dot one')); ok(await D('NC OTHER dot two')); const [b, a] = await q('SELECT id, short FROM calls ORDER BY id DESC LIMIT 2');
  assert.match(ok(await D(`d .${a.short} m1 e1`, b.id)).message, new RegExp(`on call ${a.short}`)); ok(await D('AV.M1')); ok(await D('AV E1')); ok(await D(`D.${b.short} M1`)); ok(await D(`D .${b.short} E1`));
  assert.match(ok(await D(`N .${a.short} dotted note`, b.id)).message, new RegExp(`call ${a.short}`));
  no(await D('N .999 casing found', b.id), /no unit or call/);
  no(await D('D .999 M1'), /no call .999/); ok(await D(`X .${a.short} Done`, b.id)); ok(await D('AV M1')); ok(await D('AV E1'));
});
test('a unit can create a call and goes onto it, and saved updates chain together', async () => {
  await q(`UPDATE units SET status='AV'`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL');
  const r = ok(await U('NC MVA Route 9, two cars')); assert.ok(r.callNow); assert.equal(r.openCall, undefined);
  const k = await one('SELECT * FROM calls WHERE id=$1', [r.callNow]); assert.equal(k.status, 'active'); assert.equal((await one('SELECT status FROM units WHERE id=$1', [M1.id])).status, 'ONS');
  ok(await U('N patient is awake')); const l = await one('SELECT * FROM call_log ORDER BY id DESC LIMIT 1'); assert.equal(l.call_id, k.id); assert.equal(l.unit_id, M1.id); assert.ok(l.at);
  const second = ok(await U('NC MED 5 Elm')); assert.match(second.message, /waiting for dispatch/); assert.equal(second.callNow, k.id);
  const a = ok(await U('AV', { ageMs: 60e3, expectCall: k.id, clientId: 'c1' })); assert.equal(a.callNow, null);
  const n = ok(await U('NC MED 7 Elm', { ageMs: 50e3, expectCall: a.callNow, clientId: 'c2' })); const again = await U('NC MED 7 Elm', { ageMs: 50e3, expectCall: a.callNow, clientId: 'c2' }); assert.equal(again.callNow, n.callNow);
  ok(await U('TR Mercy', { ageMs: 20e3, expectCall: n.callNow, clientId: 'c3' })); ok(await U('AV'));
});
test('M adds a note by unit, by call number, or to your own call', async () => {
  await q(`UPDATE units SET status='AV'`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL');
  ok(await D('NC OTHER m one')); ok(await D('NC OTHER m two')); const [b, a] = await q('SELECT id, short, number FROM calls ORDER BY id DESC LIMIT 2'); ok(await D(`D .${a.short} M1`));
  const last = () => one('SELECT * FROM call_log ORDER BY id DESC LIMIT 1'); let l;
  ok(await D('M M1 gate code 44', b.id)); l = await last(); assert.deepEqual([l.call_id, l.text, l.unit_id], [a.id, 'gate code 44', M1.id]);
  ok(await D(`m .${b.short} dog on scene`)); l = await last(); assert.deepEqual([l.call_id, l.text], [b.id, 'dog on scene']);
  ok(await U('M two patients')); l = await last(); assert.deepEqual([l.call_id, l.text, l.unit_id], [a.id, 'two patients', M1.id]);
  ok(await U(`M .${b.short} saw smoke`)); assert.equal((await last()).call_id, b.id); ok(await U('M M1 own unit')); assert.equal((await last()).call_id, a.id);
  no(await D('M E1 hello'), /E1 isn't on a call/); no(await U('M hello', {}, E1), /not on a call/); no(await D('M .998 hi'), /no unit or call/); no(await D('M M1'), /Missing: note/);
  ok(await D(`X .${b.short} Done`)); no(await U(`M .${b.short} late`), /is closed/);
  const args = { target: a.number, note: 'typed before the move' }; ok(await run({ user: await one('SELECT * FROM users LIMIT 1'), as: 'unit', unitId: M1.id }, { code: 'M', args, expectCall: 12345, ageMs: 9000 })); assert.equal((await last()).call_id, a.id);
  ok(await D('AV M1'));
});
test('IHQ, UHQ and PR', async () => {
  assert.deepEqual(ok(await D('ihq 12 Oak St, rear')).search, { address: '12 Oak St, rear', unit: '', from: '', to: '' }); assert.equal(ok(await D('UHQ M1')).search.unit, 'M1'); no(await D('IHQ'), /Missing: address/); no(await D('UHQ M9'), /no unit called/); no(await U('UHQ'), /only be used by a dispatcher/);
  await q(`UPDATE units SET active=false WHERE callsign='7'`); assert.equal(ok(await D('UHQ 7')).search.unit, '7'); no(await D('AV 7'), /no unit called 7/); await q(`UPDATE units SET active=true WHERE callsign='7'`);
  assert.equal(ok(await D('PR .1')).printCall, (await one('SELECT id FROM calls WHERE short=1')).id);
});
test('IHQ with a number opens the call, and RO reopens it', async () => {
  ok(await D('NC OTHER 9 Fir')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); ok(await D(`X .${k.short} Done`));
  for (const t of [`.${k.short}`, `${k.short}`, k.number]) { const r = ok(await D(`IHQ ${t}`)); assert.deepEqual(r.search, { callId: k.id }); assert.equal(r.openCall, undefined); assert.match(r.message, /closed/); }
  assert.equal(ok(await D(`IHQ ${k.short} Fir`)).search.address, `${k.short} Fir`); no(await D('IHQ .99999'), /no call/); no(await D('RC .1'), /isn't a command/);
  assert.equal(ok(await D(`RO .${k.short}`)).openCall, k.id); const a = await one('SELECT * FROM calls WHERE id=$1', [k.id]); assert.deepEqual([a.status, a.disposition, a.closed_at], ['pending', '', null]);
  assert.match((await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text, /reopened \(was closed: Done\)/); ok(await D(`X .${k.short} Done again`)); no(await U(`RO .${k.short}`), /only be used by a dispatcher/);
});
test('dates on IHQ and UHQ', async () => {
  const S = async (line, today = '2026-12-29') => { const r = ok(await D({ line, today })); return [r.search.address || r.search.unit, r.search.from, r.search.to]; };
  assert.deepEqual(await S('IHQ 12 Oak St from 12/1 to 12/15'), ['12 Oak St', '2026-12-01', '2026-12-15']);
  assert.deepEqual(await S('UHQ M1 12/15'), ['M1', '2026-12-15', '2026-12-15']); assert.deepEqual(await S('uhq m1 FROM 12/1'), ['M1', '2026-12-01', '']); assert.deepEqual(await S('UHQ M1 to 12/15/25'), ['M1', '', '2025-12-15']);
  assert.deepEqual(await S('IHQ Oak 12/1-12/15'), ['Oak', '2026-12-01', '2026-12-15']); assert.deepEqual(await S('IHQ Oak 2026-12-01 2026-12-15'), ['Oak', '2026-12-01', '2026-12-15']); assert.deepEqual(await S('UHQ M1 yesterday'), ['M1', '2026-12-28', '2026-12-28']);
  assert.deepEqual(await S('UHQ M1 from 12/20 to 1/5', '2027-01-10'), ['M1', '2026-12-20', '2027-01-05']); assert.deepEqual(await S('UHQ M1 12/30'), ['M1', '2025-12-30', '2025-12-30']);
  assert.deepEqual(await S('IHQ 12 1/2 Oak St'), ['12 1/2 Oak St', '', '']); assert.deepEqual(await S('IHQ Road to Nowhere'), ['Road to Nowhere', '', '']); assert.deepEqual(await S('IHQ today'), ['', '2026-12-29', '2026-12-29']);
  assert.deepEqual(await S('IHQ 2026-000001 St'), ['2026-000001 St', '', '']); assert.ok(ok(await D('IHQ 2026-000001')).search.callId);
  no(await D('IHQ Oak from 13/45'), /isn't a real date/); no(await D('IHQ Oak from 12/15/2026 to 12/1/2026'), /after the To date/); no(await D('UHQ 12/1'), /Which unit|no unit/);
});
test('a call closes when its last unit clears, and a reopened one is marked', async () => {
  await q(`UPDATE settings SET value='true' WHERE key='auto_close'`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV'`);
  ok(await D('NC MED 1 Close Ln')); const id = (await one('SELECT id FROM calls ORDER BY id DESC LIMIT 1')).id, k = () => one('SELECT * FROM calls WHERE id=$1', [id]), n = (await k()).short;
  ok(await D(`D .${n} M1 E1`)); ok(await U('AV')); assert.equal((await k()).status, 'active'); assert.match(ok(await D('AV E1 Transported')).message, new RegExp(`Call ${n} closed`)); assert.deepEqual([(await k()).status, (await k()).disposition, (await k()).reopened], ['closed', 'Transported', false]);
  ok(await D(`RO .${n}`)); assert.deepEqual([(await k()).status, (await k()).reopened], ['pending', true]); ok(await D(`D .${n} M1`)); ok(await D('AV M1')); assert.equal((await k()).status, 'closed');
  await q(`UPDATE settings SET value='false' WHERE key='auto_close'`);
});
test('address checking', async () => {
  const { loadCsv, verify, streetKey, forget } = await import('../server/addresses.js'), { createServer } = await import('node:http'), { readFileSync } = await import('node:fs');
  const f = (n) => readFileSync(new URL(`./fixtures/${n}.zip`, import.meta.url)), web = createServer((r, s) => { const k = /ADDRFEAT.*39049/.test(r.url) ? 'addrfeat' : /ROADS.*39049/.test(r.url) ? 'roads' : null; if (!k || !r.url.includes('TIGER2025')) return s.writeHead(404).end(); s.end(f(k)); }).listen(8877); web.unref();
  process.env.CAD_CENSUS_URL = 'http://127.0.0.1:8877'; const fresh = await import('../server/addresses.js?test'); assert.equal(await fresh.loadCounty('39049', () => {}), 9); web.close(); forget();
  const v = async (a) => { const r = await verify(a); return [r.state, r.match?.label ?? r.candidates.map((x) => `${x.label} ${x.where}`)]; };
  assert.deepEqual(await v('50 birch road'), ['yes', '50 Birch Rd']); assert.deepEqual(await v('50 Birch Rd Apt 4'), ['yes', '50 Birch Rd Apt 4']); assert.deepEqual(await v('50 birch'), ['yes', '50 Birch Rd']); assert.deepEqual(await v('5 st clair avenue'), ['yes', '5 Saint Clair Ave']);
  assert.deepEqual(await v('120 Oak St'), ['many', ['120 Oak St ZIP 43215', '120 Oak St ZIP 43001']]); assert.deepEqual(await v('12 Oak'), ['yes', '12 Oak Ave']); assert.deepEqual(await v('20 High St'), ['many', ['20 N High St ZIP 43215', '20 S High St ZIP 43215']]); assert.deepEqual(await v('20 North High Street'), ['yes', '20 N High St']);
  assert.equal((await v('9999 Birch Rd'))[0], 'number'); assert.deepEqual(await v('50 Birtch Rd'), ['none', ['50 Birch Rd ZIP 43215']]); assert.deepEqual(await v('50 Birch Ln'), ['none', ['50 Birch Rd ZIP 43215']]); assert.equal((await v('5 Nowhere Pl'))[0], 'none'); assert.equal((await v('Birch Rd'))[0], 'none');
  for (const a of ['4050 Route 9', '4050 SR 9', '4050 State Route 9']) assert.deepEqual(await v(a), ['yes', '4050 State Rte 9']); assert.equal((await v('4050 US 9'))[0], 'none');
  for (const a of ['Rt 9 / Mill Rd', 'Mill Rd and State Route 9', 'mill @ rt 9']) assert.equal((await v(a))[0], 'yes', a); assert.equal((await v('Birch Rd & Mill Rd'))[0], 'none');
  const at = (await verify('50 Birch Rd')).match; assert.ok(Math.abs(at.lon + 82.97) < 1e-5 && at.lat > 39.98 && at.lat < 39.99);
  assert.deepEqual([streetKey('I- 70').base, streetKey('Interstate 70').suf], ['#70', 'i']);
  // calls
  await q(`UPDATE units SET status='AV'`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); const last = () => one('SELECT * FROM calls ORDER BY id DESC LIMIT 1');
  const before = (await last()).id, r = await D('NC MED 9999 Birch Rd, fall'); no(r, /no 9999 on it/); assert.deepEqual(r.needAddress, { type: 'MED', address: '9999 Birch Rd', notes: 'fall' }); assert.equal((await last()).id, before);
  ok(await D('NC MED 50 birch road')); let k = await last(); assert.deepEqual([k.address, k.verified], ['50 Birch Rd', 'yes']); assert.ok(k.lat); ok(await D(`D .${k.short} M1`)); ok(await D('AV M1'));
  const pick = (await verify('120 Oak St')).candidates[1].id; ok(await D({ code: 'NC', args: { type: 'MED', address: '120 Oak St', pick } })); k = await last(); assert.equal(k.verified, 'yes'); assert.ok(k.lon > -82.9); assert.equal(k.address, '120 Oak St (ZIP 43001)'); assert.deepEqual(await v(k.address), ['yes', k.address]);
  ok(await D({ code: 'NC', args: { type: 'MED', address: '1 Faraway Rd', unverify: 'Out of county' } })); k = await last(); assert.deepEqual([k.verified, k.unverified_reason], ['override', 'Out of county']); ok(await D(`D .${k.short} M1`)); ok(await D('AV M1'));
  ok(await U('NC MVA field by the barn')); k = await last(); assert.equal(k.verified, 'no'); const block = await D(`D .${k.short} E1`); no(block, /isn't verified/); assert.equal(block.fixAddress, k.id);
  ok(await D(`UV .${k.short} No address, field`)); ok(await D(`D .${k.short} E1`)); no(await D(`UV .${k.short}`), /Missing: reason/); ok(await D('AV M1')); ok(await D('AV E1'));
  ok(await D('NC MED 50 Birch Rd')); k = await last(); assert.match(ok(await D(`ADR .${k.short} 9999 Birch Rd`)).message, /not verified/); no(await D(`D .${k.short} E1`), /isn't verified/); ok(await D(`ADR .${k.short} 60 Birch Rd`)); ok(await D(`D .${k.short} E1`)); ok(await D('AV E1'));
  await q(`UPDATE settings SET value='false' WHERE key='require_verify'`); ok(await D('NC MED 1 Faraway Rd')); k = await last(); assert.equal(k.verified, 'no'); ok(await D(`D .${k.short} E1`)); ok(await D('AV E1')); await q(`UPDATE settings SET value='true' WHERE key='require_verify'`);
  // the county's own list
  assert.match((await loadCsv('a,b\n1,2')).error, /missing: house number/); assert.deepEqual(await loadCsv('LON,LAT,NUMBER,STREET,CITY\n-82.9705,39.9841,50,"Birch Road",Columbus\n,,5,X,\n'), { added: 1, skipped: 1 }); const e = await verify('50 Birch Rd'); assert.deepEqual([e.state, e.match.lat, e.match.exact], ['yes', 39.9841, true]);
  await q('DELETE FROM streets'); await q('DELETE FROM address_points');
});
test('L, LO and UAD', async () => {
  await q(`UPDATE units SET status='AV', on_duty=true`); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); const u = () => one('SELECT * FROM units WHERE id=$1', [M1.id]);
  no(await D('L M1'), /already logged in/); assert.match(ok(await D('LO M1')).message, /M1 logged out$/); assert.equal((await u()).on_duty, false); no(await D('LO M1'), /already logged out/);
  ok(await D('NC OTHER duty')); const n = (await one('SELECT short FROM calls ORDER BY id DESC LIMIT 1')).short; no(await D(`D .${n} M1`), /logged out. Log it in with L M1/); no(await D('AV M1'), /logged out/);
  ok(await D('L M1')); assert.deepEqual([(await u()).on_duty, (await u()).status], [true, 'AV']);
  await q(`INSERT INTO sessions (token,user_id,unit_id) VALUES ('tok',1,$1)`, [M1.id]);
  no(await D('LO M1'), /signed on \(Tess\)\. Send LO again/); no(await D('LO M1'), /Send LO again/);     // a bounced key is not the second time
  assert.equal((await u()).on_duty, true); await new Promise((r) => setTimeout(r, 450)); assert.match(ok(await D('LO M1')).message, /crew signed off/); assert.equal((await one(`SELECT unit_id FROM sessions WHERE token='tok'`)).unit_id, null);
  ok(await D('L M1')); ok(await D('UAD M1 getting fuel')); assert.deepEqual([(await u()).status, (await u()).status_note], ['BSY', 'getting fuel']); no(await D(`D .${n} M1`), /unable to dispatch. Make it available/); ok(await D('AV M1')); assert.equal((await u()).status_note, '');
  ok(await D(`D .${n} M1`)); no(await D('UAD M1'), /on call/); ok(await D('LO M1')); ok(await D('L M1')); ok(await D('AV M1')); no(await U('LO M1'), /only be used by a dispatcher/); ok(await U('UAD lunch')); ok(await D('AV M1'));
});
test('C closes with a dispo and a comment, typed or from boxes', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); const mk = async () => { ok(await D('NC OTHER close me')); return one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); }, get = (k) => one('SELECT * FROM calls WHERE id=$1', [k.id]);
  let k = await mk(); no(await D(`C .${k.short}`), /Missing: dispo/); no(await D(`C .${k.short} ZZZ`), /ZZZ isn't a dispo. Use one of: .*TRN/); assert.equal((await get(k)).status, 'pending');
  ok(await D(`c .${k.short} trn went to Mercy, no change`)); assert.deepEqual([(await get(k)).status, (await get(k)).disposition], ['closed', 'Transported']); assert.deepEqual((await q('SELECT text FROM call_log WHERE call_id=$1 ORDER BY id DESC LIMIT 2', [k.id])).map((x) => x.text), ['Call closed: Transported', 'went to Mercy, no change']);
  no(await D(`C .${k.short} REF`), /is closed/); assert.equal(ok(await D(`IHQ .${k.short}`)).search.callId, k.id); ok(await D(`RO .${k.short}`)); assert.equal((await get(k)).status, 'pending');
  ok(await D({ code: 'C', args: { target: `.${k.short}`, disposition: 'Refused care', comment: 'signed' } })); assert.equal((await get(k)).disposition, 'Refused care');
  await q(`UPDATE settings SET value='true' WHERE key='auto_close'`); k = await mk(); ok(await D(`D .${k.short} M1`)); ok(await D('AV M1')); assert.deepEqual([(await get(k)).status, (await get(k)).disposition], ['closed', '']); assert.match(ok(await D(`C .${k.short} FA`)).message, /already closed. Dispo is now False alarm/);
  k = await mk(); ok(await D(`D .${k.short} M1`)); ok(await D('AV M1 trn')); assert.equal((await get(k)).disposition, 'Transported'); await q(`UPDATE settings SET value='false' WHERE key='auto_close'`);
  assert.deepEqual(ok(await D({ code: 'UHQ', args: { unit: 'M1', from: '12/1', to: '12/15' }, today: '2026-12-29' })).search, { address: '', unit: 'M1', from: '2026-12-01', to: '2026-12-15' }); no(await D({ code: 'IHQ', args: { address: 'Oak', from: 'soon' } }), /can't read the date soon/);
});
test('every IHQ and UHQ box finds the right calls', async () => {
  const { search } = await import('../server/search.js'), { CALL_BOXES, UNIT_BOXES } = await import('../public/search-boxes.js'), find = async (x) => (await search(new URLSearchParams(x), {}, 'dispatcher')).map((c) => c.id);
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); await q(`UPDATE units SET grp='North', vehicle='Truck 4', radio='R-77' WHERE id=$1`, [M1.id]); await q(`UPDATE sessions SET unit_id=$1 WHERE token='tok'`, [M1.id]);
  const args = { type: 'FIRE', address: '88 Zebra Ct', priority: '4', lat: '41.5', lon: '-80.25', caller: 'Pat Example', phone: '(555) 010-4477', caller_address: '9 Caller Way', source: '911', weapons: 'None seen', agency: 'Agency9', service: 'Rescue9', group: 'Grp9', area: 'Area9', district: 'Dist9', inc_name: 'Mill incident', notes: 'smoke from purple shed' };
  ok(await D({ code: 'NC', args })); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); assert.equal(k.details.weapons, 'None seen'); assert.equal(k.details.type, undefined);
  ok(await D(`D .${k.short} E1`)); await new Promise((r) => setTimeout(r, 5)); ok(await D(`D .${k.short} M1`)); ok(await D(`C .${k.short} GOA`)); await q(`UPDATE units SET grp='', vehicle='', radio='' WHERE id=$1`, [M1.id]);
  const want = { callno: `.${k.short}`, type: 'fire', address: '88 zebra court', agency: 'agency9', service: 'rescue9', group: 'grp9', area: 'area9', district: 'dist9', caller: 'pat ex', phone: '555-010-4477', caller_address: 'caller way', prime: 'e1', dispo: 'goa', disp_by: 'tess', entry_by: 'tess', lon: '-80.251', lat: '41.501', inc_name: 'mill', comment: 'purple shed', priority: '4', unit: 'm1', groups: 'north', operator: 't', crew: 'tess', vehicle: 'truck 4', radio: 'r-77' };
  for (const [key] of [...CALL_BOXES, ...UNIT_BOXES]) if (key !== 'from' && key !== 'to') { assert.ok(want[key], `no test for ${key}`); assert.ok((await find({ [key]: want[key] })).includes(k.id), `${key} should find it`); if (!['unit', 'operator'].includes(key)) assert.ok(!(await find({ [key]: key === 'priority' ? '9' : key === 'lat' || key === 'lon' ? '10' : 'zzzz' })).includes(k.id), `${key} should filter`); }
  assert.deepEqual(await find({ comment: 'purple', type: 'FIRE' }), [k.id]); assert.deepEqual(await find({ comment: 'purple', type: 'MED' }), []); assert.deepEqual(await find({ unit: 'E1', vehicle: 'truck 4' }), []);
  assert.deepEqual(ok(await D({ code: 'IHQ', args: { caller: 'pat', dispo: 'GOA' } })).search, { caller: 'pat', dispo: 'GOA', address: '', unit: '', from: '', to: '' }); assert.equal(ok(await D({ code: 'UHQ', args: { radio: 'R-77' } })).search.radio, 'R-77'); assert.equal(ok(await D({ code: 'IHQ', args: { callno: `.${k.short}` } })).search.callId, k.id);
  no(await D({ code: 'IHQ', args: {} }), /Missing/); no(await D({ code: 'IHQ', args: { type: 'NOPE' } }), /no incident type NOPE/); await q(`UPDATE sessions SET unit_id=NULL WHERE token='tok'`);
});
test('CHG changes a call by number or by unit', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); const get = (id) => one('SELECT * FROM calls WHERE id=$1', [id]); await q('DELETE FROM streets'); await q('DELETE FROM address_points');
  ok(await D('NC MED 1 Old St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'), n = k.short; ok(await D('NC OTHER 5 Other St')); const o = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1');
  assert.match(ok(await D(`CHG .${n} 2 New St, MVA, 1`, o.id)).message, /changed: type, priority, address/); let c = await get(k.id); assert.deepEqual([c.address, c.type, c.priority], ['2 New St', 'MVA', 1]); assert.equal((await get(o.id)).address, '5 Other St');
  ok(await D(`chg ${n} fire 3`, o.id)); c = await get(k.id); assert.deepEqual([c.type, c.priority, c.address], ['FIRE', 3, '2 New St']); assert.equal((await get(o.id)).type, 'OTHER');
  no(await D('CHG M1 MED'), /M1 isn't on a call/); ok(await D(`D .${n} M1`)); ok(await D('CHG M1 med')); assert.equal((await get(k.id)).type, 'MED'); no(await D(`CHG .${n} MED`), /Nothing was different/); no(await D(`CHG .${n} MED MVA`), /two types/); no(await U('CHG 2 New St'), /only be used by a dispatcher/);
  ok(await D({ code: 'CHG', args: { target: `.${n}`, phone: '555 0100', agency: 'EMS', comment: 'caller called back' } })); c = await get(k.id); assert.deepEqual([c.phone, c.details.agency], ['555 0100', 'EMS']); ok(await D({ code: 'CHG', args: { target: 'M1', agency: '' } })); assert.equal((await get(k.id)).details.agency, undefined);
  no(await D({ code: 'CHG', args: { target: 'M1', lat: 'north', priority: '1' } }), /have to be numbers/); assert.equal((await get(k.id)).priority, 3); ok(await D({ code: 'CHG', args: { target: 'M1', lat: '39.9', lon: '-83' } })); assert.equal((await get(k.id)).lat, 39.9);
  await q(`INSERT INTO address_points (num,name,base,dir,suf,lat,lon) VALUES ('7','Elm St','elm','','st',40,-83)`); const f = ok(await D(`CHG .${n} 99 Elm St, MVA`)); assert.match(f.message, /changed: type, address not changed/); assert.deepEqual([f.fixAddress, f.address], [k.id, '99 Elm St']); c = await get(k.id); assert.deepEqual([c.address, c.type], ['2 New St', 'MVA']);
  no(await D(`CHG .${n} 99 Elm St`), /Address not changed/); ok(await D({ code: 'CHG', args: { target: `.${n}`, address: '99 Elm St', unverify: 'New address' } })); assert.equal((await get(k.id)).verified, 'override'); ok(await D(`CHG .${n} 7 elm street`)); c = await get(k.id); assert.deepEqual([c.address, c.verified, c.lat], ['7 Elm St', 'yes', 40]);
  ok(await D('AV M1')); ok(await D(`C .${n} FA`)); no(await D(`CHG .${n} MED`), /is closed. Reopen/); await q('DELETE FROM address_points');
});
test('transport places and TRC', async () => {
  const { save } = await import('../server/admin.js'); await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`);
  const base = { code: 'TRGH', label: 'General', roles: ['dispatcher', 'unit'], fields: [{ key: 'unit', type: 'unit', label: 'Unit', required: true }], actions: [{ do: 'set_status', status: 'TRN' }, { do: 'set_dest', text: 'General Hospital', address: '1 Hospital Dr' }] }; await save('commands', null, base);
  await assert.rejects(save('commands', null, { ...base, code: 'TRXX', actions: [{ do: 'set_dest', text: '' }] }), /place to transport to/i); await assert.rejects(save('commands', null, { ...base, code: 'TRXX', actions: [{ do: 'set_dest', text: '{nope}' }] }), /no blank/);
  const cu = () => one('SELECT * FROM call_units WHERE unit_id=$1 ORDER BY id DESC LIMIT 1', [M1.id]), st = async () => (await one('SELECT status FROM units WHERE id=$1', [M1.id])).status, last = async () => (await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text;
  no(await D('TRGH M1'), /isn't on a call/); ok(await D('NC MED 1 Trip St')); const n = (await one('SELECT short FROM calls ORDER BY id DESC LIMIT 1')).short; ok(await D(`D .${n} M1`)); no(await D('TRC M1'), /isn't transporting/); assert.equal(await st(), 'DSP');
  assert.match(ok(await D('TRGH M1')).message, /M1 transporting, to General Hospital/); assert.deepEqual([await st(), (await cu()).dest, (await cu()).dest_address, await last()], ['TRN', 'General Hospital', '1 Hospital Dr', 'Transporting to General Hospital, 1 Hospital Dr']);
  ok(await U('TRC 1207')); assert.deepEqual([await st(), (await cu()).dest, await last()], ['ARR', 'General Hospital', 'Ending mileage 1207']); assert.ok((await q('SELECT text FROM call_log')).some((l) => l.text === 'Transport complete: General Hospital'));
  ok(await D('OS M1')); assert.equal((await cu()).dest, ''); ok(await U('TR Mercy, 10')); assert.equal((await cu()).dest, 'Mercy'); ok(await D('TA M1')); ok(await D('AV M1')); await q(`DELETE FROM commands WHERE code='TRGH'`);
});
test('no AV: C clears everyone, P takes one unit off, L brings a busy unit back', async () => {
  const { commands } = await import('../server/defaults.js'); assert.ok(!commands.some((m) => m[0] === 'AV')); await q(`UPDATE commands SET active=false WHERE code='AV'`);
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); const get = (id) => one('SELECT * FROM calls WHERE id=$1', [id]), st = async (u) => (await one('SELECT status FROM units WHERE id=$1', [u.id])).status;
  ok(await D('NC MED 1 Pull St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'), n = k.short; ok(await D(`D .${n} M1 E1`)); no(await D('AV M1'), /isn't a command/);
  assert.match(ok(await D('P M1 closer unit found')).message, /M1 available, off call/); assert.deepEqual([(await get(k.id)).status, await st(M1), await st(E1)], ['active', 'AV', 'DSP']); assert.equal((await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text, 'Preempted: closer unit found'); no(await D('P M1'), /isn't on a call/);
  await q(`UPDATE settings SET value='true' WHERE key='auto_close'`); assert.match(ok(await D('P E1')).message, /back in Pending dispatch/); assert.equal((await get(k.id)).status, 'pending'); await q(`UPDATE settings SET value='false' WHERE key='auto_close'`);
  ok(await D(`D .${n} M1 E1`)); no(await D('OOS M1'), /Preempt it first with P M1/); no(await U('P'), /only be used by a dispatcher/); ok(await D(`C .${n} TRN all done`)); assert.deepEqual([(await get(k.id)).status, (await get(k.id)).disposition, await st(M1), await st(E1)], ['closed', 'Transported', 'AV', 'AV']);
  ok(await D(`RO .${n}`)); ok(await D(`D .${n} M1`)); ok(await D('P M1')); assert.equal((await get(k.id)).reopened, false); ok(await D(`C .${n} FA`));
  ok(await D('UAD M1 fuel')); no(await D(`D .${n} M1`), /closed|unable/); assert.match(ok(await D('L M1')).message, /M1 available/); no(await D('L M1'), /already logged in and available/); ok(await U('OOS flat tire')); assert.match(ok(await U('L')).message, /M1 available/); no(await U('L E1'), /own unit/);
  await q(`UPDATE commands SET active=true WHERE code='AV'`);
});
test('a crew clears with a dispo, and the last one closes the call', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); ok(await D('NC MED 1 Clear St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'), get = () => one('SELECT * FROM calls WHERE id=$1', [k.id]);
  no(await U('CLR TRN'), /isn't on a call/); ok(await D(`D .${k.short} M1 E1`)); no(await U('CLR'), /Missing: dispo/); no(await U('CLR ZZZ'), /isn't a dispo/); assert.equal((await one('SELECT status FROM units WHERE id=$1', [M1.id])).status, 'DSP');
  assert.match(ok(await U('CLR REF patient signed')).message, /other units are still on call/); assert.equal((await get()).status, 'active'); assert.deepEqual((await q('SELECT text FROM call_log WHERE call_id=$1 ORDER BY id DESC LIMIT 2', [k.id])).map((x) => x.text), ['Cleared: Refused care', 'patient signed']);
  assert.match(ok(await U('CLR trn', {}, E1)).message, new RegExp(`Call ${k.short} closed`)); assert.deepEqual([(await get()).status, (await get()).disposition], ['closed', 'Transported']); no(await D('CLR M1 TRN'), /only be used by a unit/);
});
test('C with a unit clears only that unit, and a call number clears everyone', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true`); const S = await one(`SELECT * FROM units WHERE callsign='7'`);
  const mk = async (us) => { ok(await D('NC MED 1 Split St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); ok(await D(`D .${k.short} ${us}`)); return k; }, get = async (k) => { const r = await one('SELECT * FROM calls WHERE id=$1', [k.id]); return [r.status, r.disposition]; }, on = async (k) => (await q('SELECT u.callsign FROM call_units cu JOIN units u ON u.id=cu.unit_id WHERE call_id=$1 AND cleared_at IS NULL ORDER BY cu.id', [k.id])).map((x) => x.callsign).join(' ');
  let k = await mk('M1 E1 7'); assert.match(ok(await D('C M1 REF signed')).message, new RegExp(`M1 available, call ${k.short} stays open with E1 and 7`)); assert.deepEqual([await on(k), ...await get(k)], ['E1 7', 'active', '']);
  assert.deepEqual((await q('SELECT text FROM call_log WHERE call_id=$1 AND unit_id=$2 ORDER BY id DESC LIMIT 2', [k.id, M1.id])).map((x) => x.text), ['Cleared: Refused care', 'signed']); assert.equal((await one('SELECT status FROM units WHERE id=$1', [E1.id])).status, 'DSP');
  no(await D('C M1 REF'), /isn't on a call/); no(await D('C E1'), /Missing: dispo/); ok(await D('C E1 REF')); assert.match(ok(await D('C 7 TRN')).message, new RegExp(`Call ${k.short} closed`)); assert.deepEqual(await get(k), ['closed', 'Transported']);
  k = await mk('M1 E1 7'); ok(await D('C M1 E1 TRN')); assert.deepEqual([await on(k), ...await get(k)], ['7', 'active', '']); ok(await D(`D .${k.short} M1`)); ok(await D('C M1, 7 TRN both')); assert.deepEqual([await on(k), ...await get(k)], ['', 'closed', 'Transported']);
  k = await mk('M1'); const k2 = await mk('E1'); no(await D('C M1 E1 TRN'), /Clear them separately/); assert.equal(await on(k), 'M1'); no(await D({ code: 'C', args: { target: 'M1 ZZ', disposition: 'TRN' } }), /no unit called ZZ/); ok(await D({ code: 'C', args: { target: 'M1', disposition: 'TRN' } })); ok(await D(`D .${k2.short} M1 7`));
  ok(await D(`C .${k2.short} TRN`)); assert.deepEqual([await on(k2), ...await get(k2)], ['', 'closed', 'Transported']);
});
test('LO on a call logs the unit off when it clears', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true, log_off=false`); await q('UPDATE sessions SET unit_id=$1', [M1.id]);
  const u = async (x = M1) => { const r = await one('SELECT * FROM units WHERE id=$1', [x.id]); return [r.on_duty, r.log_off]; }, mk = async (us) => { ok(await D('NC MED 1 Home St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); ok(await D(`D .${k.short} ${us}`)); return k; }, log = async (k) => (await q('SELECT text FROM call_log WHERE call_id=$1 ORDER BY id', [k.id])).map((x) => x.text);
  let k = await mk('M1 E1'); assert.match(ok(await D('LO M1')).message, new RegExp(`M1 will log off when it clears call ${k.short}`)); assert.deepEqual(await u(), [true, true]); no(await D('LO M1'), /already set to log off/); ok(await U('OS')); assert.deepEqual(await u(), [true, true]);
  assert.match(ok(await U('CLR TRN')).message, /M1 logged out, crew signed off/); assert.deepEqual([await u(), await u(E1)], [[false, false], [true, false]]); assert.equal((await one('SELECT count(*)::int AS n FROM sessions WHERE unit_id=$1', [M1.id])).n, 0); for (const t of ['Set to log off after this call', 'Logged off']) assert.ok((await log(k)).includes(t), t);
  ok(await D('LO E1')); assert.match(ok(await D('L E1')).message, /E1 stays logged in/); ok(await D('C E1 TRN')); assert.deepEqual(await u(E1), [true, false]);                       // cancelled
  ok(await D('L M1')); k = await mk('M1 E1'); ok(await D('LO M1 E1')); ok(await D(`C .${k.short} TRN`)); assert.deepEqual([await u(), await u(E1)], [[false, false], [false, false]]);             // closing the call logs off everyone who was set
  ok(await D('L M1 E1')); k = await mk('M1'); ok(await D('LO M1 E1')); assert.deepEqual([await u(), await u(E1)], [[true, true], [false, false]]); ok(await D('C M1 TRN')); assert.deepEqual(await u(), [false, false]);  // one waits, one goes now
  ok(await D('L M1')); k = await mk('M1'); ok(await D('LO M1')); no(await U('L'), /is on call/); assert.match(ok(await D('P M1')).message, /off call \d+, M1 logged out/); assert.deepEqual([await u(), (await one('SELECT status FROM calls WHERE id=$1', [k.id])).status], [[false, false], 'pending']);
  ok(await D('L M1')); ok(await D(`D .${k.short} M1`)); ok(await D('P M1')); assert.deepEqual(await u(), [true, false]);                                                                        // not set to log off, so it stays in
  await q(`UPDATE units SET status='AV', on_duty=true`);
});
test('CL changes a unit\'s location and nothing else', async () => {
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true, log_off=false`); await q('DELETE FROM map_items'); await q(`INSERT INTO map_items (name,shape,coords) VALUES ('Station 2','point','[-83,40]')`);
  const u = () => one('SELECT * FROM units WHERE id=$1', [M1.id]), last = async () => (await one('SELECT text FROM call_log ORDER BY id DESC LIMIT 1')).text;
  no(await D('CL'), /Which unit/); no(await D('CL M1'), /Where is M1/); assert.match(ok(await D('CL M1 station 2')).message, /M1 is now at Station 2$/); assert.deepEqual([(await u()).place, (await u()).place_lat, (await u()).status], ['Station 2', 40, 'AV']);
  ok(await D('NC MED 1 Stay St')); const k = await one('SELECT * FROM calls ORDER BY id DESC LIMIT 1'); ok(await D(`D .${k.short} M1`)); assert.equal((await u()).place, ''); ok(await D('OS M1'));
  assert.match(ok(await U('CL 5th / Oak, by the park')).message, /M1 is now at 5th \/ Oak, by the park/); assert.deepEqual([(await u()).place, (await u()).status, await last()], ['5th / Oak, by the park', 'ONS', 'Location: 5th / Oak, by the park']); assert.deepEqual(await one('SELECT address, lat, status FROM calls WHERE id=$1', [k.id]), { address: '1 Stay St', lat: k.lat, status: 'active' }); assert.equal((await one('SELECT dest FROM call_units WHERE unit_id=$1 AND cleared_at IS NULL', [M1.id])).dest, '');
  ok(await U('CL')); assert.equal((await u()).place, ''); ok(await D('CL M1 2 Elm St')); ok(await U('TR Mercy')); assert.equal((await u()).place, ''); ok(await D('CL M1 Gas station')); ok(await U('CLR TRN')); assert.equal((await u()).place, 'Gas station');
  ok(await D('LO M1')); assert.equal((await u()).place, ''); no(await D('CL M1 here'), /logged out/); ok(await D('L M1')); await q('DELETE FROM map_items');
});
test('reopen and priority', async () => { ok(await D('PRI 2 1')); ok(await D('X 2 Done')); assert.equal((await one('SELECT status FROM units WHERE id=$1', [M1.id])).status, 'AV'); ok(await D('RO 2')); no(await D('RO 2'), /already open/); });
test('a box picks its units for a call, and says who was skipped', async () => {
  const { save, remove } = await import('../server/admin.js'), { addBoxes } = await import('../server/boxes.js'), { boxUnits, boxText } = await import('../public/boxes.js');
  await q('UPDATE call_units SET cleared_at=now() WHERE cleared_at IS NULL'); await q(`UPDATE units SET status='AV', on_duty=true, status_note=''`); await q(`UPDATE calls SET status='closed'`); await q('DELETE FROM streets'); await q('DELETE FROM address_points'); (await import('../server/addresses.js')).forget();
  await q(`INSERT INTO streets (name,base,dir,suf,ranged,lfrom,lto,rfrom,rto,zipl,zipr,line) VALUES
    ('Box Rd','box','','rd',true,1,99,2,98,'43001','43001','[[-83,40],[-83.01,40]]'),('Box Rd','box','','rd',true,101,199,100,198,'43001','43001','[[-83.01,40],[-83.02,40]]'),('Box Rd','box','','rd',true,301,399,300,398,'43002','43002','[[-83.5,40.2],[-83.51,40.2]]'),('Far Ln','far','','ln',true,1,99,2,98,'43001','43001','[[-83.005,39.999],[-83.005,40.001]]')`);
  const S = await one(`SELECT * FROM units WHERE callsign='7'`), area = (d) => ({ kind: 'area', coords: [[-83 - d, 40 - d], [-83 + d, 40 - d], [-83 + d, 40 + d], [-83 - d, 40 + d]] }), other = (...units) => [{ types: [], units }];
  const bad = (b, re) => assert.rejects(save('boxes', null, b), re);
  await bad({ name: '', covers: [area(1)], plans: other(M1.id) }, /name/); await bad({ name: 'x', covers: [], plans: other(M1.id) }, /cover/); await bad({ name: 'x', covers: [area(1)], plans: other() }, /at least one unit/);
  await bad({ name: 'x', covers: [{ kind: 'street', name: 'Nope St' }], plans: other(M1.id) }, /isn't a street/); await bad({ name: 'x', covers: [{ kind: 'street', name: 'Box Rd', from: 50 }], plans: other(M1.id) }, /both/); await bad({ name: 'x', covers: [{ kind: 'address', address: '900 Box Rd' }], plans: other(M1.id) }, /no 900/);
  await bad({ name: 'x', covers: [area(1)], plans: [...other(M1.id), { types: ['MVA'], units: [E1.id] }, { types: ['MVA'], units: [M1.id] }] }, /two unit lists/);
  const big = await save('boxes', null, { name: 'Big', covers: [area(0.2)], plans: [...other(M1.id, E1.id), { types: ['MVA'], units: [S.id] }] }); await save('boxes', null, { name: 'Small', covers: [area(0.006)], plans: other(E1.id) });
  await save('boxes', null, { name: 'Street', covers: [{ kind: 'street', name: 'box road', from: 100, to: 400, zip: '43001' }], plans: other(E1.id, S.id) }); const school = await save('boxes', null, { name: 'School', covers: [{ kind: 'address', address: '150 Box Rd' }], plans: other(S.id) });
  await bad({ name: 'x', covers: [{ kind: 'address', address: '150 box road' }], plans: other(M1.id) }, /School already covers/); await save('boxes', school.id, { ...school, covers: school.covers, plans: school.plans });
  const state = async () => { const calls = await q(`SELECT * FROM calls WHERE status<>'closed' ORDER BY id`), on = await q('SELECT * FROM call_units WHERE cleared_at IS NULL'); for (const k of calls) k.units = on.filter((x) => x.call_id === k.id).map((x) => x.unit_id); await addBoxes(calls); return { calls, units: await q('SELECT * FROM units WHERE active'), statuses: await q('SELECT * FROM statuses') }; };
  const pick = async (line) => { if (line) ok(await D(line)); const s = await state(), b = boxUnits(s.calls.at(-1), s); return b && [b.name, ...b.units]; };
  assert.deepEqual(await pick('NC MED 90 Box Rd'), ['Big', 'M1', 'E1']);              // only the big area reaches it
  assert.deepEqual(await pick('NC MVA 90 Box Rd'), ['Big', '7']);                      // other units for this type
  assert.deepEqual(await pick('NC MED 1 Box Rd'), ['Small', 'E1']);                    // the smaller of two areas
  assert.deepEqual(await pick('NC MED 160 Box Rd'), ['Street', 'E1', '7']);            // a street beats an area
  assert.deepEqual(await pick('NC MED 150 Box Rd Apt 4'), ['School', '7']);            // an exact address beats both
  assert.equal(await pick('NC MED 350 Box Rd'), null);                                 // same street name, other town
  ok(await D('NC MED 90 Box Rd')); const n = (await one('SELECT short FROM calls ORDER BY id DESC LIMIT 1')).short, say = async () => { const s = await state(); return boxText(boxUnits(s.calls.find((k) => k.short === n), s)); };
  ok(await D('LO E1')); assert.equal(await say(), 'Big: M1 selected. Not selected: E1 is logged out.');
  ok(await D('UAD M1 fuel')); assert.equal(await say(), 'Big: no units are free. Not selected: M1 is busy (fuel), E1 is logged out.'); ok(await D('L M1')); ok(await D('L E1'));
  const k1 = (await one(`SELECT short FROM calls WHERE status<>'closed' ORDER BY id LIMIT 1`)).short; ok(await D(`D .${k1} E1`)); assert.equal(await say(), `Big: M1 selected. Not selected: E1 is on call ${k1}.`);
  ok(await D(`D .${n} M1`)); assert.equal((await state()).calls.find((k) => k.short === n).box, undefined);     // a call that has units is left alone
  await save('incident_types', null, { code: 'TMPX', label: 'Temp' }); await save('boxes', big.id, { ...big, plans: [...big.plans, { types: ['TMPX'], units: [M1.id] }] }); const plans = async () => (await one('SELECT plans FROM boxes WHERE id=$1', [big.id])).plans.map((p) => p.types.join());
  await save('incident_types', 'TMPX', { code: 'TMPY', label: 'Temp' }); assert.deepEqual(await plans(), ['', 'MVA', 'TMPY']); await remove('incident_types', 'TMPY'); assert.deepEqual(await plans(), ['', 'MVA']);
  await remove('boxes', big.id); assert.equal((await q('SELECT * FROM boxes')).length, 3);
});
