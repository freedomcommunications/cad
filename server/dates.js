// Reads the dates at the end of a search: "12 Oak St from 12/1 to 12/15", "EMA1 12/15", "EMA1 to 12/15", "EMA1 yesterday".
const DATE = String.raw`(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{4}|[/-]\d{2})?|\d{4}-\d{1,2}-\d{1,2}|today|yesterday)`;
const RANGE = new RegExp(String.raw`(?:^|\s+)(?:(?:(?:from|fr|on)\s+)?(${DATE})(?:\s*(?:\bto\b|\bthru\b|\bthrough\b|-|\s)\s*(${DATE}))?|(?:to|thru|through|before)\s+(${DATE}))\s*$`, 'i');
const iso = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };

/** today is the dispatcher's own date, since the server's clock may be set to another time zone. */
function read(text, today, after) {
  const t = text.toLowerCase(), [ty] = today.split('-').map(Number);
  if (t === 'today') return today;
  if (t === 'yesterday') return new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10);
  let m = /^(\d{4})-(\d+)-(\d+)$/.exec(t); if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d+)[/-](\d+)(?:[/-](\d+))?$/.exec(t); if (!m) return null;
  if (m[3]) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  // No year: the last time that day came around, or for the end of a range, the first one after its start.
  const from = after ? +after.slice(0, 4) : ty, tries = after ? [0, 1, 2, 3, 4] : [0, -1, -2, -3, -4];
  for (const k of tries) { const d = iso(from + k, +m[1], +m[2]); if (d && (after ? d >= after : d <= today)) return d; }
  return null;
}
/** Dates typed into separate From and To boxes. */
export function boxDates(from, to, today) {
  const out = {}; from = String(from ?? '').trim(); to = String(to ?? '').trim();
  if (from) { out.from = read(from, today); if (!out.from) return { error: `I can't read the date ${from}.` }; }
  if (to) { out.to = read(to, today, out.from); if (!out.to) return { error: `I can't read the date ${to}.` }; }
  return out.from && out.to && out.to < out.from ? { error: 'The From date is after the To date.' } : out;
}
export function takeDates(line, today) {
  const m = RANGE.exec(line);
  if (!m) { const odd = /\s(?:from|to|on)\s+(\d\S*)\s*$/i.exec(line); return odd && /[/-]/.test(odd[1]) ? { error: `I can't read the date ${odd[1]}.` } : { rest: line }; }
  const rest = line.slice(0, m.index), out = { rest };
  if (m[3]) { out.to = read(m[3], today); if (!out.to) return { error: `${m[3]} isn't a real date.` }; return out; }
  out.from = read(m[1], today); if (!out.from) return { error: `${m[1]} isn't a real date.` };
  // "from 12/1" means since then. A date on its own means just that day.
  if (m[2]) { out.to = read(m[2], today, out.from); if (!out.to) return { error: `${m[2]} isn't a real date.` }; if (out.to < out.from) return { error: 'The From date is after the To date.' }; }
  else if (!/^\s*(from|fr)\s/i.test(m[0])) out.to = out.from;
  return out;
}
