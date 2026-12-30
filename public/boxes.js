// Which of a box's units can go right now, and why the others can't. Used by the dispatch screen and the tests.
export function boxUnits(call, s) {
  if (!call?.box) return null;
  const units = [], skipped = [];
  for (const b of call.box.units) {
    const u = s.units.find((x) => x.id === b.id), on = u && s.calls.find((k) => k.units.includes(u.id)), st = u && s.statuses.find((x) => x.code === u.status);
    const why = !u ? 'turned off' : !u.on_duty ? 'logged out' : on ? `on call ${on.short}` : !st?.available ? `busy${u.status_note ? ` (${u.status_note})` : ` (${st?.label.toLowerCase() ?? u.status})`}` : null;
    if (why) skipped.push({ callsign: b.callsign, why }); else units.push(b.callsign);
  }
  return { name: call.box.name, units, skipped };
}
export const skippedText = (b) => (b.skipped.length ? `Not selected: ${b.skipped.map((x) => `${x.callsign} is ${x.why}`).join(', ')}.` : '');
export const boxText = (b) => (!b.units.length && !b.skipped.length ? `${b.name} has no units set for this type of call.` : [b.units.length ? `${b.name}: ${b.units.join(', ')} selected.` : `${b.name}: no units are free.`, skippedText(b)].filter(Boolean).join(' '));
