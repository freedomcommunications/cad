// Shared pieces for every screen. Text always goes in as text, never as HTML.
import { CALL_BOXES, UNIT_BOXES, CHANGE_BOXES } from './search-boxes.js';
export function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.'), el = document.createElement(t);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);
export const fill = (el, ...kids) => { const y = el.scrollTop; el.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false)); el.scrollTop = y; return el; };

export async function api(path, body, method) {
  let r;
  try { r = await fetch(`/api/${path}`, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'x-cad': '1', ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); } catch { throw Object.assign(new Error("Can't reach the CAD server."), { offline: true }); }
  const d = await r.json().catch(() => null);
  if (r.status === 401 && path !== 'login') { location.href = '/'; throw new Error('Sign in again.'); }
  if (!r.ok || d === null) throw Object.assign(new Error(d?.error ?? "Can't reach the CAD server."), { offline: r.status >= 502, status: r.status });
  return d;
}
/** Keeps a screen current: a live connection, plus a check every 15 seconds in case it drops. */
export function live(refresh, onLink) {
  let busy = false, again = false;
  const go = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try { await refresh(); onLink?.(true); } catch (e) { if (e.offline) onLink?.(false); else { console.error(e); } }
    busy = false; if (again) { again = false; go(); }
  };
  const connect = () => { const w = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`); w.onopen = go; w.onmessage = go; w.onclose = () => setTimeout(connect, 3000); };
  connect(); go(); setInterval(go, 15000);
  return go;
}
const pad = (n) => String(n).padStart(2, '0');
export const time = (t) => { if (!t) return ''; const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
export const day = (t) => (t ? new Date(t).toLocaleDateString() : '');
export const stamp = (t) => (t ? `${day(t)} ${time(t)}` : '');
export const since = (t, now) => { const m = Math.max(0, Math.floor((now - new Date(t)) / 60000)); return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${Math.floor(m / 1440)}d`; };
export const inkOn = (c) => { const n = parseInt(c.slice(1), 16), l = [n >> 16, (n >> 8) & 255, n & 255].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); const y = l[0] * 0.2126 + l[1] * 0.7152 + l[2] * 0.0722; return y > 0.179 ? '#0b151c' : '#fff'; };
export const chip = (text, color) => h('span.chip', { style: { background: color, color: inkOn(color) } }, text);
export const field = (label, input) => h('label.f', null, label, input);
export const select = (props, options) => { const s = h('select', props, options.map(([v, l]) => h('option', { value: v }, l))); if (props?.value != null) s.value = props.value; return s; };
export const store = { get(k, d = null) { try { return JSON.parse(localStorage.getItem(`cad.${k}`)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(`cad.${k}`, JSON.stringify(v)); } catch { /* storage is optional */ } } };

export function dialog(title, content, { wide, onclose } = {}) {
  const d = h(`dialog${wide ? '.wide' : ''}`, { 'aria-label': title }, h('div.stack', null, h('div.row', null, h('h1.grow', null, title), h('button.plain', { type: 'button', onclick: () => d.close() }, 'Cancel')), content));
  d.addEventListener('close', () => { d.remove(); onclose?.(); }); document.body.append(d); d.showModal(); return d;
}
export const theme = () => document.documentElement.dataset.theme ?? 'night';
const listeners = [];
export const onTheme = (f) => listeners.push(f);
export function setTheme(t) { document.documentElement.dataset.theme = t; store.set('theme', t); listeners.forEach((f) => f(t)); }
document.documentElement.dataset.theme = store.get('theme', 'night');

export function topbar(el, { agency, me, here, extra }) {
  const link = (href, label, show = true) => show && h('a', { href, 'aria-current': here === href ? 'page' : null }, label);
  const clock = h('span.clock');
  const tick = () => { clock.textContent = time(Date.now()); }; tick(); setInterval(tick, 1000);
  fill(el, h('h1', null, agency), clock, extra, h('span.grow'), h('span.row', { style: { gap: '16px' } },
    link('/dispatch', 'Dispatch', me.roles.includes('dispatcher')), link('/unit', 'Unit', me.roles.includes('unit')), link(here === '/unit' ? '/recall?as=unit' : '/recall', 'Recall'), link('/admin', 'Admin', me.roles.includes('admin')),
    h('button.plain', { onclick: () => setTheme(theme() === 'day' ? 'night' : 'day') }, 'Day / night'),
    h('button.plain', { onclick: async () => { await api('logout', {}); store.set('unitState', null); location.href = '/'; } }, 'Sign out')));
}

/** Asks for whatever blanks a button still needs, then runs the command. Returns args, or null if cancelled. */
export function askFields(cmd, s, args, { hide = [], optional = true } = {}) {
  const fields = cmd.fields.filter((f) => !hide.includes(f.type) && args[f.key] === undefined && (f.required || (optional && f.type !== 'call')));
  if (!fields.length) return Promise.resolve(args);
  const inOut = cmd.actions.some((a) => a.do === 'unit_login'), list = s.units.filter((u) => (inOut ? !u.on_duty || !s.statuses.find((x) => x.code === u.status)?.available : u.on_duty));
  return new Promise((done) => {
    let result = null;
    const inputs = fields.map((f) => {
      const name = f.required ? f.label : `${f.label} (optional)`, base = { name: f.key, required: f.required };
      const el = f.type === 'type' ? select(base, [['', 'Choose a type'], ...s.types.filter((t) => t.active).map((t) => [t.code, `${t.code}  ${t.label}`])])
        : f.type === 'dispo' ? select(base, [['', 'Choose a dispo'], ...s.dispos.map((d) => [d.code, `${d.code}  ${d.label}`])])
        : f.type === 'unit' ? select(base, [['', ''], ...list.map((u) => [u.callsign, u.callsign])])
        : f.type === 'units' ? select({ ...base, multiple: true, size: 6 }, list.map((u) => [u.callsign, `${u.callsign}  ${s.statuses.find((x) => x.code === u.status)?.label}`]))
        : f.type === 'call' || f.type === 'target' ? select(base, [['', ''], ...s.calls.map((c) => [c.number, `${c.short}  ${c.address}`])])
        : f.type === 'priority' ? select(base, [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, n]))
        : h('input', { ...base, inputMode: f.type === 'number' ? 'decimal' : 'text', autocomplete: 'off' });
      return [f, el, field(name, el)];
    });
    const form = h('form.stack', { onsubmit: (e) => { e.preventDefault(); result = { ...args }; for (const [f, el] of inputs) { const v = f.type === 'units' ? [...el.selectedOptions].map((o) => o.value) : el.value; if (v.length) result[f.key] = v; } d.close(); } }, inputs.map((x) => x[2]), h('div', null, h('button.main', null, cmd.label)));
    const d = dialog(cmd.label, form, { onclose: () => done(result) });
    inputs[0][1].focus();
  });
}
export const logList = (log) => h('ul.log.who', null, h('li.heads', { 'aria-hidden': true }, h('span', null, 'Time'), h('span', null, 'Unit'), h('span', null, 'What happened'), h('span', null, 'Entered by')), log.map((l) => h('li', null, h('time', { title: `${stamp(l.at)}, entered by ${l.by ?? 'system'}` }, time(l.at)), h('b', null, l.callsign ?? ''), h('p', null, l.text, new Date(l.received_at) - new Date(l.at) > 5000 && h('span.soft', null, ` (sent late, received ${time(l.received_at)})`)), h('span.by', null, l.by ?? ''))));
export function timesTable(d) {
  const first = (s) => Math.min(...d.units.map((u) => (u.times[s.code] ? +new Date(u.times[s.code]) : Infinity)));   // columns run in the order things happened
  const used = d.statuses.filter((s) => first(s) < Infinity).sort((a, b) => first(a) - first(b));
  return h('table', null, h('thead', null, h('tr', null, h('th', null, 'Unit'), used.map((s) => h('th', null, s.label)))), h('tbody', null, d.units.map((u) => h('tr', null, h('td', null, h('b', null, u.callsign)), used.map((s) => h('td', null, time(u.times[s.code])))))));
}
export function helpDialog(cmds) {
  dialog('Commands', h('table', null, h('tbody', null, cmds.map((c) => h('tr', null, h('td', null, h('b', null, c.format)), h('td', null, c.label, c.aliases.length ? h('span.soft', null, ` (also ${c.aliases.join(', ')})`) : ''))))), { wide: true });
}
/** The command line: Enter runs, up and down step through what you typed before.
 *  Typing a command and pressing Tab opens a box for each blank. Tab moves between them, Enter sends, Esc goes back. */
export function commandLine(form, { run, commands, state, start, unitsFor }) {
  const input = $('input', form), hint = $('.hint', form); let past = [], at = 0, open = null;
  const find = () => commands().find((x) => [x.code, ...x.aliases].includes(input.value.trim().split(/[\s.]+/)[0].toUpperCase()));
  const close = () => { if (!open) return; open.box.remove(); open = null; input.hidden = hint.hidden = false; input.value = ''; hint.textContent = ''; };
  const lists = { dispo: (s) => s.dispos.map((x) => [x.code, x.label]), type: (s) => s.types.filter((x) => x.active).map((x) => [x.code, x.label]), unit: (s) => s.units.map((u) => [u.callsign, u.kind]), units: (s) => s.units.map((u) => [u.callsign, u.kind]), target: (s) => s.units.map((u) => [u.callsign, u.kind]) };
  function openBoxes(cmd) {
    const s = state(), rest = input.value.trim().replace(/^[^\s.]+\s*/, ''), unit = s.as === 'unit', given = start?.(cmd) ?? {};
    const looks = cmd.actions.every((a) => a.do === 'search_calls'), edits = cmd.actions.some((a) => a.do === 'change_call'), dot = /^[.#]?\d+$|^\d{4}-\d+$/.test(rest);
    const fields = looks || edits ? (edits ? CHANGE_BOXES : cmd.fields.some((f) => f.key === 'unit') ? UNIT_BOXES : CALL_BOXES).map(([key, label, type]) => ({ key, label, type: type ?? 'text' })) : [...cmd.fields.filter((f) => !(unit && ['unit', 'units', 'call', 'target'].includes(f.type)))];
    const restKey = looks ? (fields[0].key === 'unit' ? 'unit' : dot ? 'callno' : 'address') : fields[0]?.key;
    if (!fields.length) return false;
    const boxes = fields.map((f, i) => {
      const el = h('input', { value: (f.key === restKey && rest) || given[f.key] || '', autocomplete: 'off', spellcheck: false, placeholder: f.type === 'date' ? '12/1' : f.type === 'call' ? '.12' : '' }), wide = f.type === 'text' && !looks && !edits ? '.wide' : ['address', 'comment', 'add_location', 'caller_address'].includes(f.key) ? '.big' : '', opts = lists[f.type]?.(s);
      if (!opts) return [f, el, h(`label.blank${wide}`, null, f.label, el)];
      const id = `opts-${f.key}`; el.setAttribute('list', id); return [f, el, h('label.blank', null, f.label, el, h('datalist', { id }, opts.map(([v, l]) => h('option', { value: v }, l || v))))];
    });
    const now = new Map();                              // CHG: what each box was filled in with, so only real changes are sent
    open = { cmd, boxes, now, edits, box: h(`span.blanks${fields.length > 8 ? '.many' : ''}`, null, h('b', { title: cmd.label }, cmd.code), boxes.map((x) => x[2])) };
    if (edits) {
      const get = (k) => boxes.find((b) => b[0].key === k)[1];
      const load = () => {                              // fill in the call as it is now, leaving anything already typed alone
        const t = get('target').value.trim().toUpperCase(), n = t.replace(/^[.#]/, ''), st = state(), u = st.units.find((x) => x.callsign === t), c = u ? st.calls.find((x) => x.units.includes(u.id)) : /^\d{1,6}$/.test(n) ? st.calls.find((x) => x.short === Number(n)) : st.calls.find((x) => x.number === n);
        for (const [f, el] of boxes.slice(1)) { if (f.key === 'comment' || el.value !== (now.get(f.key) ?? '')) continue; const v = c ? String(c[f.key] ?? c.details?.[f.key] ?? '') : ''; el.value = v; now.set(f.key, v); }
      };
      get('target').addEventListener('change', load); load();
    }
    const cb = boxes.find((b) => b[0].type === 'call')?.[1], ub = boxes.find((b) => b[0].type === 'units')?.[1];
    if (cb && ub && unitsFor) { let auto = ''; const sync = () => { if (ub.value.trim() !== auto) return; ub.value = auto = unitsFor(cmd, cb.value) ?? ''; }; cb.addEventListener('change', sync); sync(); }
    boxes[0][1].addEventListener('keydown', (e) => { if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); close(); input.value = cmd.code; input.focus(); } });
    input.hidden = hint.hidden = true; input.after(open.box); const first = looks ? boxes[0] : edits ? boxes[boxes[0][1].value ? 1 : 0] : boxes.find((b) => !b[1].value) ?? boxes[0]; first[1].focus(); first[1].select(); return true;
  }
  input.addEventListener('input', () => { const c = find(); hint.textContent = c ? c.format : ''; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) { const c = find(); if (c && openBoxes(c)) e.preventDefault(); return; }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault(); at = Math.max(0, Math.min(past.length, at + (e.key === 'ArrowUp' ? -1 : 1))); input.value = past[at] ?? '';
  });
  form.addEventListener('keydown', (e) => { if (open && e.key === 'Enter' && e.target !== input && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (open) {
      const mine = open, args = {}; for (const [f, el] of mine.boxes) { const v = el.value.trim(); if (mine.edits && f.key !== 'target') { if (v !== (mine.now.get(f.key) ?? '').trim()) args[f.key] = v; } else if (v) args[f.key] = f.type === 'units' ? v.split(/[\s,]+/) : v; }
      if (await run({ code: mine.cmd.code, args })) { if (open === mine) { close(); input.focus(); } } else if (open === mine && !$('dialog[open]')) (mine.boxes.find(([f, el]) => f.required && !el.value.trim()) ?? mine.boxes[0])[1].focus();
      return;
    }
    const line = input.value.trim(); if (!line) return;
    if (line === '?') { input.value = ''; helpDialog(commands()); return; }
    const chg = find(); if (chg?.actions.some((a) => a.do === 'change_call') && !/^[^\s.]+[\s.]+\S+[\s,]+\S/.test(line)) { openBoxes(chg); return; }     // "CHG .12" on its own opens the boxes too
    past = [...past.filter((x) => x !== line), line].slice(-50); at = past.length;
    const r = await run({ line }); if (r === 'keep') return;
    if (r) { input.value = ''; hint.textContent = ''; } else input.select();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('dialog[open]')) { close(); input.focus(); input.select(); } });
  return { input, close };
}
