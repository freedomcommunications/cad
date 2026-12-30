// First-run contents. Everything here can be changed on the admin page afterwards.
export const statuses = [
  // code, label, color, available, clears_call, needs_call, sort
  ['AV', 'Available', '#2e9e6b', true, true, false, 10],
  ['DSP', 'Dispatched', '#d9a021', false, false, true, 20],
  ['ENR', 'Enroute', '#d9702b', false, false, true, 30],
  ['ONS', 'On scene', '#cf3f4f', false, false, true, 40],
  ['TRN', 'Transporting', '#8a63d2', false, false, true, 50],
  ['ARR', 'At destination', '#4a7fd6', false, false, true, 60],
  ['BSY', 'Unable to dispatch', '#7d8b99', false, false, false, 70, true],
  ['OOS', 'Out of service', '#4b5966', false, false, false, 80, true],
];
export const dispositions = [['TRN', 'Transported'], ['REF', 'Refused care'], ['NPF', 'No patient found'], ['CAN', 'Cancelled'], ['FA', 'False alarm'], ['GOA', 'Gone on arrival'], ['OTH', 'Other']];
export const types = [
  ['MED', 'Medical', 2, '#cf3f4f'], ['MVA', 'Vehicle accident', 2, '#d9702b'], ['FIRE', 'Fire', 1, '#e0482e'],
  ['ALARM', 'Alarm', 3, '#d9a021'], ['TRANS', 'Transfer', 4, '#8a63d2'], ['ASSIST', 'Public assist', 4, '#4a7fd6'], ['OTHER', 'Other', 5, '#7d8b99'],
];
const D = ['dispatcher'], B = ['dispatcher', 'unit'];
const unit = { key: 'unit', type: 'unit', label: 'Unit', required: true };
const call = { key: 'call', type: 'call', label: 'Call number', required: true };
const text = (key, label, required = false) => ({ key, type: 'text', label, required });
const num = (key, label) => ({ key, type: 'number', label, required: false });
const st = (status) => ({ do: 'set_status', status });
const log = (t) => ({ do: 'log', text: t });
// code, label, aliases, roles, fields, actions, button, color, sort
export const commands = [
  ['NC', 'New call', [], B, [{ key: 'type', type: 'type', label: 'Incident type', required: true }, text('address', 'Address', true), text('notes', 'Notes')], [{ do: 'create_call', status: 'ONS' }], false, '#3d5468', 10],
  ['D', 'Dispatch', ['DISP'], D, [call, { key: 'units', type: 'units', label: 'Units', required: true }], [{ do: 'assign', status: 'DSP' }], true, '#d9a021', 20],
  ['ER', 'Enroute', ['ENR'], B, [unit], [st('ENR')], true, '#d9702b', 30],
  ['OS', 'On scene', ['ONS'], B, [unit], [st('ONS')], true, '#cf3f4f', 40],
  ['TR', 'Transport', ['TRN'], B, [unit, text('destination', 'Destination', true), num('mileage', 'Starting mileage')], [st('TRN'), { do: 'set_dest', text: '{destination}' }, log('Starting mileage {mileage}')], true, '#8a63d2', 50],
  ['TRC', 'Transport complete', ['TA', 'ARR'], B, [unit, num('mileage', 'Ending mileage')], [{ do: 'end_transport' }, st('ARR'), log('Ending mileage {mileage}')], true, '#4a7fd6', 60],
  ['CL', 'Change location', [], B, [unit, text('location', 'Location')], [{ do: 'set_place' }], true, '#3f8f9b', 65],
  ['CLR', 'Clear', [], ['unit'], [unit, { key: 'disposition', type: 'dispo', label: 'Dispo', required: true }, text('comment', 'Comment')], [{ do: 'clear_unit' }], true, '#2e9e6b', 75],
  ['UAD', 'UAD', ['BSY'], B, [unit, text('reason', 'Reason')], [st('BSY')], true, '#7d8b99', 80],
  ['OOS', 'Out of service', [], B, [unit, text('reason', 'Reason')], [st('OOS')], true, '#4b5966', 90],
  ['M', 'Add note', ['N', 'NOTE'], B, [{ key: 'target', type: 'target', label: 'Unit or call number', required: true }, text('note', 'Note', true)], [log('{note}')], true, '#3d5468', 100],
  ['CHG', 'Change a call', ['CHANGE'], D, [{ key: 'target', type: 'target', label: 'Call or unit', required: true }, text('address', 'Address'), { key: 'type', type: 'type', label: 'Incident type', required: false }, { key: 'priority', type: 'priority', label: 'Priority', required: false }], [{ do: 'change_call' }], false, '#3d5468', 105],
  ['PRI', 'Change priority', [], D, [call, { key: 'priority', type: 'priority', label: 'Priority (1 is highest)', required: true }], [{ do: 'set_field', field: 'priority' }], false, '#3d5468', 110],
  ['TYP', 'Change type', [], D, [call, { key: 'type', type: 'type', label: 'Incident type', required: true }], [{ do: 'set_field', field: 'type' }], false, '#3d5468', 120],
  ['ADR', 'Change address', [], D, [call, text('address', 'Address', true)], [{ do: 'set_field', field: 'address' }], false, '#3d5468', 130],
  ['C', 'Close call', ['X', 'CLOSE'], D, [{ key: 'target', type: 'target', label: 'Call or unit', required: true }, { key: 'disposition', type: 'dispo', label: 'Dispo', required: true }, text('comment', 'Comment')], [{ do: 'close_call' }], false, '#3d5468', 140],
  ['RO', 'Reopen call', ['REOPEN'], D, [call], [{ do: 'reopen_call' }], false, '#3d5468', 150],
  ['UV', 'Unverify address', [], D, [call, text('reason', 'Reason', true)], [{ do: 'unverify' }], false, '#3d5468', 135],
  ['P', 'Preempt', [], D, [{ key: 'units', type: 'units', label: 'Units', required: true }, text('reason', 'Reason')], [{ do: 'preempt' }], false, '#3d5468', 25],
  ['L', 'Log in unit', [], B, [{ key: 'units', type: 'units', label: 'Units', required: true }], [{ do: 'unit_login' }], false, '#3d5468', 92],
  ['LO', 'Log out unit', [], D, [{ key: 'units', type: 'units', label: 'Units', required: true }], [{ do: 'unit_logout' }], false, '#3d5468', 94],
  ['IHQ', 'Find calls by address or number', [], D, [text('address', 'Address or call number', true)], [{ do: 'search_calls' }], false, '#3d5468', 170],
  ['UHQ', 'Find calls by unit', [], D, [unit], [{ do: 'search_calls' }], false, '#3d5468', 180],
  ['PR', 'Print call', ['PRINT'], D, [call], [{ do: 'print_call' }], false, '#3d5468', 190],
];
export const settings = { agency: 'Advanced CAD', auto_close: false, require_verify: true, map_sync_seconds: 300, map_center: [-98.5, 39.5], map_zoom: 3.5 };
