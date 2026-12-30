import { Map as GLMap, Marker, Popup, NavigationControl, setWorkerUrl, LngLatBounds } from './vendor/maplibre-gl.mjs';
import { h, api, store, inkOn, theme, onTheme } from './lib.js';
import * as gl from './vendor/maplibre-gl.mjs';
setWorkerUrl(new URL('./vendor/maplibre-gl-worker.mjs', import.meta.url).href);
const protocol = new pmtiles.Protocol(); gl.addProtocol('pmtiles', protocol.tile);

// The stock dark map hides its roads. These colors keep streets and their names readable at night.
const NIGHT = { ...basemaps.namedFlavor('dark'), background: '#0f1c26', earth: '#182833', water: '#0d3550', buildings: '#213441', park_a: '#19342f', park_b: '#19342f', wood_a: '#19342f', wood_b: '#19342f',
  other: '#3f5665', minor_service: '#3f5665', minor_a: '#58707f', minor_b: '#4b6372', link: '#7e97a5', major: '#8fa7b4', highway: '#c79a45', railway: '#5b6b76', boundaries: '#7d93a1',
  minor_service_casing: '#101c25', minor_casing: '#101c25', link_casing: '#101c25', major_casing_late: '#101c25', major_casing_early: '#101c25', highway_casing_late: '#101c25', highway_casing_early: '#101c25',
  roads_label_minor: '#d5e1e8', roads_label_minor_halo: '#101c25', roads_label_major: '#eef4f7', roads_label_major_halo: '#101c25', subplace_label: '#b4c7d2', subplace_label_halo: '#101c25', city_label: '#eef4f7', city_label_halo: '#101c25', address_label: '#b4c7d2', address_label_halo: '#101c25' };

// ---------- a copy of the map kept on this device ----------
const idb = () => new Promise((ok, no) => { const r = indexedDB.open('cad-map', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const idbDo = async (mode, f) => { const db = await idb(); try { return await new Promise((ok, no) => { const t = db.transaction('files', mode), r = f(t.objectStore('files')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); } };
export const savedMap = (kind = 'basemap') => idbDo('readonly', (s) => s.get(kind)).catch(() => null);
export async function saveMap(kind, info, progress) {
  const r = await fetch(`/maps/${kind}.pmtiles`); if (!r.ok) throw new Error("Couldn't get the map from the server.");
  const parts = []; let got = 0; const rd = r.body.getReader();
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; progress?.(Math.floor(got / info.size * 100)); }
  if (got !== info.size) throw new Error('The map download was cut off. Try again.');
  const rec = { version: info.version, blob: new Blob(parts) };
  try { await idbDo('readwrite', (s) => s.put(rec, kind)); } catch { throw new Error("This device doesn't have room for the map."); }
  return rec;
}

export async function createMap(el, { info, onCall, onUnit } = {}) {
  const box = h('div.gl'), note = h('div.note', { hidden: true }); el.append(box, note);
  let items = store.get('mapItems', { v: '', items: [] }), base = null, photos = null, wantPhotos = store.get('photos', true), marks = [], pins = [], drawing = null, names = [];
  const empty = { type: 'FeatureCollection', features: [] }; let drawn = empty;
  const style = () => {
    const root = location.origin, sat = photos && wantPhotos, day = theme() === 'day' && !sat, flavor = day ? 'light' : 'dark';
    const s = { version: 8, sources: { items: { type: 'geojson', data: geo() }, draw: { type: 'geojson', data: drawn } }, layers: [{ id: 'ground', type: 'background', paint: { 'background-color': day ? '#d5dde2' : '#14232f' } }] };
    if (sat) { s.sources.photos = { type: 'raster', url: `pmtiles://${photos}`, tileSize: 256, attribution: 'USDA, USGS The National Map' }; s.layers.push({ id: 'photos', type: 'raster', source: 'photos' }); }
    if (base) {
      s.glyphs = `${root}/vendor/fonts/{fontstack}/{range}.pbf`; s.sprite = `${root}/vendor/sprites/${flavor}`;
      s.sources.base = { type: 'vector', url: `pmtiles://${base}`, attribution: '© OpenStreetMap' };
      const all = basemaps.layers('base', day ? basemaps.namedFlavor('light') : NIGHT, { lang: 'en' });
      // Over photos, only street names and faint road lines are drawn, so the ground stays visible.
      s.layers.push(...(sat ? all.filter((l) => l.type === 'symbol' || (l.type === 'line' && l.id.startsWith('roads_') && !/casing|tunnel/.test(l.id))).map((l) => (l.type === 'line' ? { ...l, paint: { ...l.paint, 'line-opacity': 0.4 } } : l)) : all));
    }
    for (const src of ['items', 'draw']) s.layers.push(
      { id: `${src}-area`, type: 'fill', source: src, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.22 } },
      { id: `${src}-line`, type: 'line', source: src, paint: { 'line-color': ['get', 'color'], 'line-width': 3 } });
    return s;
  };
  const feature = (i) => ({ type: 'Feature', properties: { id: i.id ?? 0, color: i.color }, geometry: i.shape === 'line' ? { type: 'LineString', coordinates: i.coords } : { type: 'Polygon', coordinates: [[...i.coords, i.coords[0]]] } });
  const geo = () => ({ type: 'FeatureCollection', features: items.items.filter((i) => i.shape !== 'point').map(feature) });
  const toggle = h('button.sat', { type: 'button', hidden: true, onclick: () => { wantPhotos = !wantPhotos; store.set('photos', wantPhotos); label(); map.setStyle(style(), { diff: false }); } }); el.append(toggle);
  const label = () => { toggle.hidden = !photos; toggle.textContent = wantPhotos ? 'Show street map' : 'Show satellite'; };
  async function source(kind, b) {                      // this device's saved copy if it's current (or there's no server copy to compare), else the server's
    const saved = await savedMap(kind);
    if (saved && (!b || saved.version === b.version)) { const key = `saved-${kind}-${saved.version}`; if (!protocol.get(key)) protocol.add(new pmtiles.PMTiles(new pmtiles.FileSource(new File([saved.blob], key)))); return key; }
    return b ? `${location.origin}/maps/${kind}.pmtiles?v=${b.version}` : null;
  }
  async function setBase(i) {
    const [a, b] = [await source('basemap', i?.basemap), await source('satellite', i?.satellite)];
    note.hidden = !!(a || b); note.textContent = 'No map yet. An admin can load the county under Admin, Map.';
    if (a !== base || b !== photos) { base = a; photos = b; label(); map?.setStyle(style(), { diff: false }); }
  }
  let map; await setBase(info);
  map = new GLMap({ container: box, style: style(), center: info?.center ?? [-98.5, 39.5], zoom: info?.zoom ?? 3.5, attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false });
  map.touchZoomRotate.disableRotation(); map.addControl(new NavigationControl({ showCompass: false }));
  map.on('error', (e) => console.warn('map:', e.error?.message));
  onTheme(() => map.setStyle(style(), { diff: false }));
  const about = (i, at) => new Popup({ closeButton: false }).setLngLat(at).setDOMContent(h('div', null, h('b', null, i.name), i.note && h('div', { style: { whiteSpace: 'pre-wrap' } }, i.note))).addTo(map);
  map.on('click', (e) => { if (drawing) return drawing([e.lngLat.lng, e.lngLat.lat]); const f = map.getLayer('items-area') && map.queryRenderedFeatures(e.point, { layers: ['items-area', 'items-line'] })[0]; const i = f && items.items.find((x) => x.id === f.properties.id); if (i) about(i, e.lngLat); });
  const pin = (cls, text, color, at, click, title) => new Marker({ element: h(`div.pin.${cls}`, { title, style: { background: color, color: inkOn(color) }, onclick: (e) => { if (drawing) return; e.stopPropagation(); click?.(); } }, text) }).setLngLat(at).addTo(map);
  const drawItems = () => { pins.forEach((p) => p.remove()); pins = items.items.filter((i) => i.shape === 'point').map((i) => pin('place', i.name, i.color, i.coords, () => about(i, i.coords), i.note)); map.getSource('items')?.setData(geo()); };
  drawItems();
  const put = (d) => { drawn = d; const src = map.getSource('draw'); if (src) src.setData(d); else map.once('load', () => map.getSource('draw')?.setData(drawn)); };   // the map may still be loading
  return {
    map, setBase,
    /** Picks up new map items, or a new street map, when the server has one. */
    async sync(force) { const d = await api('map'); if (force || d.itemsVersion !== items.v) { items = { v: d.itemsVersion, items: d.items }; store.set('mapItems', items); drawItems(); } await setBase(d); return d; },
    show(s) {
      marks.forEach((m) => m.remove()); marks = [];
      for (const c of s.calls) if (c.lat != null) { const t = s.types.find((x) => x.code === c.type); const on = c.units.map((id) => s.units.find((u) => u.id === id)?.callsign).filter(Boolean); marks.push(pin('call', `${c.short} ${c.type}${on.length ? `: ${on.join(' ')}` : ''}`, t?.color ?? '#d9822b', [c.lon, c.lat], () => onCall?.(c), c.address)); }
      // With no recent GPS, a unit shows where CL said it is.
      for (const u of s.units) if (!u.gps && u.place && u.place_lat != null) { const t = s.statuses.find((x) => x.code === u.status); marks.push(pin('unit', u.callsign, t.color, [u.place_lon, u.place_lat], () => onUnit?.(u), `${t.label}, at ${u.place}, set ${new Date(u.place_at).toLocaleTimeString()}`)); } else if (u.lat != null) { const t = s.statuses.find((x) => x.code === u.status); marks.push(pin('unit', u.callsign, t.color, [u.lon, u.lat], () => onUnit?.(u), `${t.label}, position from ${new Date(u.loc_at).toLocaleTimeString()}`)); }
    },
    go(c) { if (c?.lat != null) map.easeTo({ center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 14), duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500 }); },
    draw(fn) { drawing = fn; map.getCanvas().style.cursor = fn ? 'crosshair' : ''; if (!fn) put(empty); },
    preview(i) { const min = i.shape === 'area' ? 3 : 2; put(i.shape !== 'point' && i.coords.length >= min ? { type: 'FeatureCollection', features: [feature(i)] } : empty); },
    /** Shows a set of areas, lines and named spots, replacing the last set. */
    paint(list, spots = []) { put({ type: 'FeatureCollection', features: list.map(feature) }); names.forEach((x) => x.remove()); names = spots.map((x) => pin('place', x.name, x.color, x.at)); },
    fit([w, s, e, n]) { map.fitBounds(new LngLatBounds([w, s], [e, n]), { padding: 20, duration: 0 }); },
    marker: (at, color = '#f3b63f') => pin('call', 'Here', color, at),
  };
}
