// Downloads USGS aerial photos for an area and packs them into one .pmtiles file, the same kind of file the street map uses.
import { createReadStream, createWriteStream, openSync, writeSync, closeSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
const URL_ = process.env.CAD_IMAGERY_URL ?? 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
export const MAXZOOM = 16;                              // as close as USGS publishes ready-made tiles

export function tileId(z, x, y) {
  let d = (4 ** z - 1) / 3;
  for (let s = 2 ** z / 2; s >= 1; s /= 2) { const rx = (x & s) > 0 ? 1 : 0, ry = (y & s) > 0 ? 1 : 0; d += s * s * ((3 * rx) ^ ry); if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } [x, y] = [y, x]; } }
  return d;
}
export function tilesFor([w, s, e, n], maxzoom = MAXZOOM) {
  const out = [], col = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z), row = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
  for (let z = 5; z <= maxzoom; z++) for (let x = col(w, z); x <= col(e, z); x++) for (let y = row(n, z); y <= row(s, z); y++) out.push([tileId(z, x, y), z, x, y]);
  return out.sort((a, b) => a[0] - b[0]);
}
const vi = (n, o) => { while (n > 127) { o.push(n % 128 + 128); n = Math.floor(n / 128); } o.push(n); };
function directory(list) {                              // [id, offset, length, run]
  const o = []; vi(list.length, o); let last = 0;
  for (const e of list) { vi(e[0] - last, o); last = e[0]; } for (const e of list) vi(e[3], o); for (const e of list) vi(e[2], o);
  list.forEach((e, i) => vi(i && e[1] === list[i - 1][1] + list[i - 1][2] ? 0 : e[1] + 1, o));
  return gzipSync(Buffer.from(o));
}
export async function pack(entries, dataFile, dataLen, out, [w, s, e, n], minzoom, maxzoom) {
  const leaves = [], root = []; let at = 0;
  for (let i = 0; i < entries.length; i += 4096) { const part = entries.slice(i, i + 4096), b = directory(part.map(([id, o, l]) => [id, o, l, 1])); root.push([part[0][0], at, b.length, 0]); leaves.push(b); at += b.length; }
  const r = directory(root), meta = gzipSync(JSON.stringify({ name: 'Aerial photos', attribution: 'USDA, USGS The National Map' })), h = Buffer.alloc(127); h.write('PMTiles', 0, 'latin1'); h[7] = 3;
  const m = 127 + r.length, lf = m + meta.length, d = lf + at;
  [127, r.length, m, meta.length, lf, at, d, dataLen, entries.length, entries.length, entries.length].forEach((v, i) => h.writeBigUInt64LE(BigInt(v), 8 + i * 8));
  h[96] = 1; h[97] = 2; h[98] = 1; h[99] = 3; h[100] = minzoom; h[101] = maxzoom; [w, s, e, n].forEach((v, i) => h.writeInt32LE(Math.round(v * 1e7), 102 + i * 4)); h[118] = 12; h.writeInt32LE(Math.round((w + e) / 2 * 1e7), 119); h.writeInt32LE(Math.round((s + n) / 2 * 1e7), 123);
  const fd = openSync(out, 'w'); for (const b of [h, r, meta, ...leaves]) writeSync(fd, b); closeSync(fd);
  await pipeline(createReadStream(dataFile), createWriteStream(out, { flags: 'a' }));
}
async function get(z, x, y) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(URL_.replace('{z}', z).replace('{y}', y).replace('{x}', x), { signal: AbortSignal.timeout(30e3), headers: { 'user-agent': 'advanced-cad (self-hosted map copy)' } });
      if (r.status === 404) return null; if (r.ok) return Buffer.from(await r.arrayBuffer()); throw new Error(`USGS answered ${r.status}`);
    } catch (e) { if (i >= 4) throw e; await new Promise((k) => setTimeout(k, 500 * 3 ** i)); }
  }
}
export async function download(bbox, out, tell) {
  const tiles = tilesFor(bbox), tmp = `${out}.data`, entries = []; let pos = 0, shown = -1;
  if (tiles.length > 400000) throw new Error('too large an area');
  const fd = openSync(tmp, 'w');
  try {
    // Eight at a time, written in order. The next request starts as soon as the oldest one is done.
    const ask = (i) => { const [, z, x, y] = tiles[i], p = get(z, x, y); p.catch(() => {}); return p; }, going = []; let next = 0;
    while (going.length < 8 && next < tiles.length) going.push(ask(next++));
    for (let i = 0; i < tiles.length; i++) {
      const b = await going.shift(); if (next < tiles.length) going.push(ask(next++));
      if (b?.length) { writeSync(fd, b); entries.push([tiles[i][0], pos, b.length]); pos += b.length; }
      const p = Math.floor(i / tiles.length * 100); if (p !== shown) { shown = p; tell(`Downloading satellite photos: ${p}%`); }
    }
    closeSync(fd); if (!entries.length) throw new Error('no photos for this area');
    await pack(entries, tmp, pos, out, bbox, 5, MAXZOOM);
  } finally { rmSync(tmp, { force: true }); }
}
