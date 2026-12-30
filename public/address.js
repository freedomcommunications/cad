// The address box used for new calls and for fixing an address. It checks as you type and says what it found.
import { h, api, fill, field, select } from './lib.js';
const REASONS = ['Out of county', 'New address, not on the map yet', 'Highway or mile marker', 'No street address', 'Other'];
export function addressBox({ value = '', strict, onMatch }) {
  const input = h('input', { value, required: true, autocomplete: 'off', placeholder: '12 Oak St, or Main St / Oak St' }), out = h('div.stack', { style: { gap: '6px' } }), other = h('input', { placeholder: 'Reason', autocomplete: 'off' });
  let r = null, pick = null, reason = null, asking = false, turn = 0, timer;
  const say = (cls, text) => h(`p${cls}`, { role: 'status' }, text);
  const why = () => (reason === 'Other' ? other.value.trim() : reason);
  const show = () => {
    const m = r?.match;
    fill(out, reason !== null ? [h('div.row', null, h('span.tag.warn', null, 'Unverified'), h('span.grow', null, reason === 'Other' ? other : reason), h('button', { type: 'button', onclick: () => { reason = null; asking = false; show(); } }, 'Undo'))]
      : r === null ? say('.soft', input.value.trim() ? 'Checking' : '') : m ? h('div.row', null, h('span.tag.ok', null, 'Verified'), h('span', null, `${m.label}${m.where ? `, ${m.where}` : ''}`), !m.exact && h('span.soft', null, 'Placed by block number'))
      : !r.listed ? say('.soft', 'Address checking is off until an admin loads the county under Admin, Map.') : [say('.bad', r.message), r.candidates.map((c) => h('button', { type: 'button', style: { textAlign: 'left' }, onclick: () => { pick = c.id; input.value = c.label; r = { ...r, match: c, candidates: [] }; show(); onMatch?.(c); } }, h('b', null, c.label), c.where && ` ${c.where}`))],
      reason === null && r?.listed && input.value.trim() && (asking ? h('div.row', null, 'Why?', REASONS.map((x) => h('button', { type: 'button', onclick: () => { reason = x; show(); if (x === 'Other') other.focus(); } }, x))) : h('div', null, h('button', { type: 'button', onclick: () => { asking = true; show(); } }, 'Unverify'))));
  };
  const check = async () => {
    clearTimeout(timer); const mine = ++turn, text = input.value.trim(); if (!text) { r = null; return show(); }
    try { const d = await api(`verify?address=${encodeURIComponent(text)}`); if (mine !== turn) return; r = d; if (d.match) onMatch?.(d.match); } catch (e) { if (mine === turn) r = { listed: true, state: 'none', message: e.message, candidates: [] }; }
    show();
  };
  input.addEventListener('input', () => { pick = null; r = null; clearTimeout(timer); turn++; timer = setTimeout(check, 350); show(); });
  if (value) check(); else show();
  return { el: h('div.stack', { style: { gap: '6px' } }, field('Address', input), out), input,
    /** What to send, or null if the address still needs attention. */
    async value() {
      if (r === null) await check();
      if (reason !== null) { if (!why()) { other.focus(); return null; } return { address: input.value.trim(), unverify: why() }; }
      if (r?.match || !strict) return { address: input.value.trim(), ...(pick && { pick }) };
      return null;
    } };
}
