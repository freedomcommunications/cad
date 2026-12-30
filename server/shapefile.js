// Reads the zipped shapefiles the Census Bureau publishes. Only what the address checker needs: lines and their attributes.
import { inflateRawSync } from 'node:zlib';

export function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const out = {}; let p = buf.readUInt32LE(e + 16);
  for (let i = buf.readUInt16LE(e + 10); i > 0; i--) {
    const how = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), full = buf.readUInt32LE(p + 24), n = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + n);
    if (full > 2e9) throw new Error('zip entry too large');
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(start, start + size);
    if (/\.(shp|dbf)$/i.test(name)) out[name.slice(-3).toLowerCase()] = how === 8 ? inflateRawSync(raw) : raw;
    p += 46 + n + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (!out.shp || !out.dbf) throw new Error('no shapefile inside'); return out;
}
/** Yields {row, lines}: lines is a list of [[lon, lat], ...]. */
export function* features(zip) {
  const { shp, dbf } = unzip(zip), fields = [], count = dbf.readUInt32LE(4), head = dbf.readUInt16LE(8), len = dbf.readUInt16LE(10);
  for (let p = 32, at = 1; dbf[p] !== 0x0d; p += 32) { const n = dbf[p + 16]; fields.push([dbf.toString('latin1', p, p + 11).replace(/\0.*/s, ''), at, n]); at += n; }
  for (let i = 0, p = 100; i < count && p < shp.length; i++) {
    const size = shp.readUInt32BE(p + 4) * 2, b = p + 8, r = head + i * len, row = {}; p = b + size;
    for (const [k, at, n] of fields) row[k] = dbf.toString('utf8', r + at, r + at + n).trim();
    const lines = [], type = shp.readUInt32LE(b);
    if (type === 3 || type === 13 || type === 23) {
      const parts = shp.readUInt32LE(b + 36), pts = shp.readUInt32LE(b + 40), first = [...Array(parts)].map((_, k) => shp.readUInt32LE(b + 44 + k * 4)).concat(pts), o = b + 44 + parts * 4;
      for (let k = 0; k < parts; k++) { const l = []; for (let j = first[k]; j < first[k + 1]; j++) l.push([shp.readDoubleLE(o + j * 16), shp.readDoubleLE(o + j * 16 + 8)].map((x) => Math.round(x * 1e6) / 1e6)); lines.push(l); }
    }
    yield { row, lines };
  }
}
