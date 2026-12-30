// The local map server: one .pmtiles file, sent out in pieces as screens ask for them.
import { createReadStream, createWriteStream, existsSync, statSync, mkdirSync, renameSync, rmSync, openSync, readSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { Say } from './engine.js';
import * as satellite from './satellite.js';
import * as addresses from './addresses.js';

const dir = path.join(process.env.CAD_DATA ?? 'data', 'maps');
mkdirSync(dir, { recursive: true });
const FILES = { basemap: path.join(dir, 'basemap.pmtiles'), satellite: path.join(dir, 'satellite.pmtiles') }, temp = path.join(dir, 'incoming.pmtiles');
const tool = process.env.PMTILES_BIN ?? 'pmtiles';
export const job = { running: false, message: '', results: [] };

export function basemap(kind = 'basemap') {
  const file = FILES[kind];
  if (!existsSync(file)) return null;
  const s = statSync(file);
  return { size: s.size, version: Math.round(s.mtimeMs).toString(36) };
}
function accept(kind) {
  const fd = openSync(temp, 'r'), b = Buffer.alloc(8);
  readSync(fd, b, 0, 8, 0); closeSync(fd);
  if (b.toString('latin1', 0, 7) !== 'PMTiles' || b[7] !== 3) { rmSync(temp, { force: true }); throw new Say("That isn't a .pmtiles (version 3) map file."); }
  renameSync(temp, FILES[kind]);
}
export function send(req, res, kind) {
  const b = basemap(kind), file = FILES[kind];
  if (!b) { res.writeHead(404).end(); return; }
  const head = { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes', etag: `"${b.version}"`, 'cache-control': 'private, no-cache' };
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  let opts = {};
  if (m) {
    const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : b.size - 1, b.size - 1);
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${b.size}` }).end(); return; }
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${b.size}`, 'content-length': end - start + 1 });
    opts = { start, end };
  } else res.writeHead(200, { ...head, 'content-length': b.size });
  pipeline(createReadStream(file, opts), res).catch(() => {});
}
export async function upload(req, kind) {
  if (job.running) throw new Say('A map is already being loaded.');
  job.running = true; job.message = 'Receiving the map file';
  try { await pipeline(req, createWriteStream(temp)); accept(kind); job.message = 'Map loaded'; } catch (e) { rmSync(temp, { force: true }); job.message = e instanceof Say ? e.message : 'The upload was cut off.'; throw e; } finally { job.running = false; }
}

const extract = (url, bbox, maxzoom) => new Promise((ok, no) => {
  const p = spawn(tool, ['extract', url, temp, `--bbox=${bbox.join(',')}`, `--maxzoom=${maxzoom}`]);
  let tail = '';
  const hear = (d) => { tail = (tail + d).slice(-600); const pct = /(\d+)%/.exec(String(d)); if (pct) job.message = `Downloading the map: ${pct[1]}%`; };
  p.stdout.on('data', hear); p.stderr.on('data', hear);
  p.on('error', (e) => no(Object.assign(new Error(e.message), { missing: e.code === 'ENOENT' })));
  p.on('close', (n) => (n === 0 && existsSync(temp) ? ok() : no(new Error(tail.trim()))));
});
async function streets(bbox) {
  let last;
  for (let back = 0; back < 7; back++) {               // Protomaps keeps a week of daily builds
    const day = new Date(Date.now() - back * 864e5).toISOString().slice(0, 10).replaceAll('-', '');
    rmSync(temp, { force: true });
    try { await extract(`https://build.protomaps.com/${day}.pmtiles`, bbox, 15); return accept('basemap'); } catch (e) { last = e; if (e.missing) break; }
  }
  throw last;
}
/** Loads whichever parts were ticked, one after another. One failing doesn't stop the others. */
export function loadCounty({ bbox, fips, parts }, done) {
  if (job.running) throw new Say('Something is already being loaded.');
  if (!(Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite) && bbox[0] < bbox[2] && bbox[1] < bbox[3])) throw new Say('Choose a county first.');
  const tell = (m) => { job.message = m; }, steps = {
    streets: ['Street map', async () => { tell('Finding the newest street map'); await streets(bbox); return 'loaded'; }],
    addresses: ['Addresses', async () => `${(await addresses.loadCounty(String(fips), tell)).toLocaleString('en-US')} streets loaded`],
    satellite: ['Satellite', async () => { rmSync(temp, { force: true }); await satellite.download(bbox, temp, tell); accept('satellite'); return 'loaded'; }],
  };
  const list = ['streets', 'addresses', 'satellite'].filter((p) => parts?.includes(p)); if (!list.length) throw new Say('Tick at least one thing to download.');
  job.running = true; job.results = []; job.message = 'Starting';
  (async () => {
    for (const p of list) {
      const [name, fn] = steps[p];
      try { job.results.push(`${name}: ${await fn()}.`); await done?.(p); } catch (e) {
        console.error(`${name} failed:`, e.message); rmSync(temp, { force: true });
        job.results.push(`${name}: failed. ${e.missing ? 'The map download tool is missing. Run the installer again while the server has internet.' : "Check the server's internet connection and free disk space, then try again."}`);
      }
    }
    job.message = 'Finished';
  })().finally(() => { job.running = false; });
}
