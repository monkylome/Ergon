// Synthetic door-schedule generator for testing and the demo.
// Produces: previous BIM export, current BIM export, the target ("correct") schedule,
// and ground_truth.json with every planted change, so the diff engine can be verified exactly.
//
//   npm run doors:demo            → γράφει στον φάκελο input
//   node doors/gen-synthetic.js [outDir] [doorCount]
import path from 'node:path';
import fs from 'node:fs';
import { writeXlsx } from './xlsx.js';

const outDir = path.resolve(process.argv[2] || 'input');
const N = parseInt(process.argv[3] || '5000', 10);
fs.mkdirSync(outDir, { recursive: true });

// deterministic RNG
let seed = 46;
function rnd() { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;

const COLUMNS = [
  'Door Number', 'Level', 'Zone', 'Room From', 'Room To', 'Room Type', 'Door Type', 'Number of Leaves',
  'Clear Width (mm)', 'Clear Height (mm)', 'Structural Opening Width (mm)', 'Structural Opening Height (mm)',
  'Leaf Thickness (mm)', 'Leaf Type', 'Leaf Material', 'Leaf Finish', 'Frame Type', 'Frame Material', 'Frame Finish',
  'Swing Direction', 'Fire Rating', 'Smoke Seal', 'Acoustic Rating (dB)', 'Security Class', 'Lever Type',
  'Lock Type', 'Cylinder Type', 'Hinge Type', 'Hinge Qty', 'Door Closer', 'Hold Open Device', 'Panic Hardware',
  'Kick Plate', 'Door Stop', 'Vision Panel', 'Vision Panel Size', 'Glazing Type', 'Threshold', 'Access Control',
  'Electric Strike', 'Door Contact', 'Automatic Operator', 'Undercut (mm)', 'Weather Seal', 'Signage',
  'Accessible (PRM)', 'Hardware Set', 'Supplier', 'Phase', 'Remarks',
];

const LEVELS = ['B2', 'B1', 'GF', ...Array.from({ length: 18 }, (_, i) => 'L' + String(i + 1).padStart(2, '0'))];
const ZONES = ['North', 'South', 'East', 'West', 'Core'];
const PREFIXES = ['CP', 'BL', 'NW', 'SE', 'HT', 'RS', 'SP', 'TR'];
const ROOM_TYPES = [['Guest Room', 30], ['Bathroom', 22], ['Corridor', 12], ['Stair', 6], ['Plant Room', 5], ['Office', 8], ['Storage', 7], ['Lobby', 3], ['Riser', 4], ['Kitchen', 3]];
function weighted(list) { const tot = list.reduce((s, x) => s + x[1], 0); let r = rnd() * tot; for (const [v, w] of list) { if ((r -= w) <= 0) return v; } return list[0][0]; }

function makeId(used, level) {
  for (;;) {
    let id;
    const f = rnd();
    if (f < 0.4) id = pick(PREFIXES) + (100 + Math.floor(rnd() * 900)) + 'abcdefghjk'[Math.floor(rnd() * 10)];
    else if (f < 0.7) id = pick(PREFIXES) + (1 + Math.floor(rnd() * 99)) + 'abcdefghjk'[Math.floor(rnd() * 10)];
    else id = (level.startsWith('L') ? level.slice(1) : level === 'GF' ? '00' : level) + 'M' + (1 + Math.floor(rnd() * 99)) + 'abcdefgh'[Math.floor(rnd() * 8)];
    if (!used.has(id)) { used.add(id); return id; }
  }
}

function makeDoor(id, level) {
  const roomType = weighted(ROOM_TYPES);
  const stair = roomType === 'Stair', plant = roomType === 'Plant Room' || roomType === 'Riser';
  const guest = roomType === 'Guest Room';
  const leaves = stair || roomType === 'Lobby' ? (chance(0.6) ? 2 : 1) : (chance(0.08) ? 2 : 1);
  const cw = leaves === 2 ? pick([1500, 1600, 1800]) : pick([800, 850, 900, 1000]);
  const ch = pick([2100, 2200, 2400]);
  const fire = stair ? 'EI60' : plant ? pick(['EI60', 'EI90']) : guest ? 'EI30' : roomType === 'Corridor' ? pick(['EI30', 'EI60']) : pick(['—', '—', 'EI30']);
  const acoustic = guest ? pick([35, 38, 42]) : roomType === 'Bathroom' ? 30 : roomType === 'Office' ? pick([32, 35]) : 0;
  const vision = stair || roomType === 'Corridor' ? 'Yes' : 'No';
  const d = {
    'Door Number': id, 'Level': level, 'Zone': pick(ZONES),
    'Room From': `${level}-${100 + Math.floor(rnd() * 80)}`, 'Room To': `${level}-${200 + Math.floor(rnd() * 80)}`,
    'Room Type': roomType,
    'Door Type': (stair ? 'FD' : plant ? 'TD' : guest ? 'GD' : 'ID') + '-' + String(1 + Math.floor(rnd() * 12)).padStart(2, '0'),
    'Number of Leaves': leaves,
    'Clear Width (mm)': cw, 'Clear Height (mm)': ch,
    'Structural Opening Width (mm)': cw + (leaves === 2 ? 140 : 120), 'Structural Opening Height (mm)': ch + 60,
    'Leaf Thickness (mm)': fire === 'EI90' ? 64 : fire === 'EI60' ? 54 : 44,
    'Leaf Type': vision === 'Yes' ? 'Flush with vision panel' : 'Flush',
    'Leaf Material': plant ? 'Steel' : pick(['Solid core timber', 'Solid core timber', 'Engineered timber']),
    'Leaf Finish': plant ? 'Powder coat RAL 7016' : guest ? 'Walnut veneer' : pick(['Oak veneer', 'HPL white', 'Lacquer RAL 9010']),
    'Frame Type': pick(['Concealed', 'Standard', 'Flush frame']), 'Frame Material': plant || stair ? 'Steel' : 'Timber',
    'Frame Finish': plant ? 'Powder coat RAL 7016' : pick(['Paint RAL 9010', 'Oak veneer', 'Walnut veneer']),
    'Swing Direction': leaves === 2 ? 'Double' : pick(['LH', 'RH', 'LHR', 'RHR']),
    'Fire Rating': fire, 'Smoke Seal': fire !== '—' ? 'Yes' : 'No',
    'Acoustic Rating (dB)': acoustic || '—', 'Security Class': guest ? 'RC2' : plant ? 'RC3' : '—',
    'Lever Type': guest ? 'L-110 Brushed brass' : pick(['L-200 Satin stainless', 'L-210 Satin stainless']),
    'Lock Type': guest ? 'Electronic hotel lock' : plant ? 'Mortice sashlock' : pick(['Mortice latch', 'Bathroom lock', 'Mortice sashlock']),
    'Cylinder Type': guest ? '—' : pick(['Euro 70', 'Euro 80', '—']),
    'Hinge Type': pick(['Concealed 3D', 'Butt hinge SS']), 'Hinge Qty': (ch > 2200 ? 4 : 3) * leaves,
    'Door Closer': fire !== '—' ? pick(['Overhead TS 93', 'Concealed ITS 96']) : '—',
    'Hold Open Device': stair && chance(0.5) ? 'Electromagnetic' : '—',
    'Panic Hardware': stair ? 'Push bar EN 1125' : '—',
    'Kick Plate': plant || roomType === 'Kitchen' ? 'SS 300 mm' : '—', 'Door Stop': pick(['Floor', 'Wall', '—']),
    'Vision Panel': vision, 'Vision Panel Size': vision === 'Yes' ? '150x900' : '—',
    'Glazing Type': vision === 'Yes' ? (fire !== '—' ? 'Fire glass ' + fire : 'Laminated 8.8') : '—',
    'Threshold': roomType === 'Bathroom' ? 'Drop seal' : pick(['Flush', 'Drop seal']),
    'Access Control': guest || plant ? 'Yes' : 'No', 'Electric Strike': plant ? 'Yes' : 'No',
    'Door Contact': stair || plant ? 'Yes' : 'No', 'Automatic Operator': roomType === 'Lobby' ? 'Yes' : 'No',
    'Undercut (mm)': roomType === 'Bathroom' ? 10 : 5, 'Weather Seal': level === 'GF' && chance(0.3) ? 'Yes' : 'No',
    'Signage': stair ? 'Fire door keep shut' : guest ? 'Room number' : '—',
    'Accessible (PRM)': chance(0.15) ? 'Yes' : 'No',
    'Hardware Set': 'HW-' + String(1 + Math.floor(rnd() * 40)).padStart(2, '0'),
    'Supplier': pick(['Supplier A', 'Supplier B', 'Supplier C']), 'Phase': pick(['Phase 1', 'Phase 2']),
    'Remarks': chance(0.1) ? pick(['Check with interior designer', 'Coordinate with MEP', 'Mock-up approved']) : '',
  };
  return d;
}

// ---------- base model (last week's BIM) ----------
const used = new Set();
const prev = [];
for (let i = 0; i < N; i++) { const lv = pick(LEVELS); prev.push(makeDoor(makeId(used, lv), lv)); }
const clone = rows => rows.map(r => ({ ...r }));

// Parameters a door manager typically requests changes to
const EDITABLE = {
  'Lever Type': ['L-110 Brushed brass', 'L-200 Satin stainless', 'L-210 Satin stainless', 'L-300 Matt black'],
  'Leaf Finish': ['Walnut veneer', 'Oak veneer', 'HPL white', 'Lacquer RAL 9010', 'Smoked oak veneer'],
  'Frame Finish': ['Paint RAL 9010', 'Oak veneer', 'Walnut veneer', 'Paint RAL 7016'],
  'Swing Direction': ['LH', 'RH', 'LHR', 'RHR'],
  'Door Closer': ['Overhead TS 93', 'Concealed ITS 96', '—'],
  'Acoustic Rating (dB)': [30, 35, 38, 42, 45],
  'Clear Width (mm)': [800, 850, 900, 1000],
  'Hardware Set': Array.from({ length: 40 }, (_, i) => 'HW-' + String(i + 1).padStart(2, '0')),
  'Supplier': ['Supplier A', 'Supplier B', 'Supplier C'],
  'Kick Plate': ['SS 300 mm', '—'],
  'Threshold': ['Flush', 'Drop seal'],
  'Access Control': ['Yes', 'No'],
};
const other = (col, cur) => { const opts = EDITABLE[col].filter(v => String(v) !== String(cur)); return pick(opts); };
const singleLeaf = prev.filter(d => d['Number of Leaves'] === 1);

// ---------- target ("correct") schedule = prev + requested changes ----------
const target = clone(prev);
const byId = rows => Object.fromEntries(rows.map(r => [r['Door Number'], r]));
const T = byId(target);
const requests = []; // {id, col, from, to}
const touched = new Set();
while (requests.length < 60) {
  const d = pick(singleLeaf); const col = pick(Object.keys(EDITABLE));
  const key = d['Door Number'] + '|' + col;
  if (touched.has(key)) continue; touched.add(key);
  const to = other(col, T[d['Door Number']][col]);
  requests.push({ id: d['Door Number'], col, from: T[d['Door Number']][col], to });
  T[d['Door Number']][col] = to;
  if (col === 'Clear Width (mm)') { // keep consistency in the target: opening follows width
    const so = to + 120; requests.push({ id: d['Door Number'], col: 'Structural Opening Width (mm)', from: T[d['Door Number']]['Structural Opening Width (mm)'], to: so });
    T[d['Door Number']]['Structural Opening Width (mm)'] = so; touched.add(d['Door Number'] + '|Structural Opening Width (mm)');
  }
}
const newDoors = [];
for (let i = 0; i < 3; i++) { const lv = pick(LEVELS); const d = makeDoor(makeId(used, lv), lv); newDoors.push(d); target.push(d); }
const removeIds = [];
while (removeIds.length < 2) { const d = pick(prev); if (!touched.has(d['Door Number'] + '|Lever Type') && !removeIds.includes(d['Door Number'])) removeIds.push(d['Door Number']); }
const targetFinal = target.filter(d => !removeIds.includes(d['Door Number']));

// ---------- current BIM = prev + most requests applied, some wrong, some missed, plus accidents ----------
const curr = clone(prev);
const C = byId(curr);
const truth = { applied: [], wrongValue: [], pending: [], unexpected: [], addedApplied: [], addedPending: [], removedApplied: [], removedPending: [], unexpectedAdded: [], unexpectedRemoved: [], formattingNoise: 0 };
const reqShuffled = [...requests].sort(() => rnd() - 0.5);
reqShuffled.forEach((r, i) => {
  if (i < 7) { truth.pending.push(r); return; }
  if (i < 13 && typeof r.to === 'number') {
    const wrong = r.to + pick([10, -10, 50]); C[r.id][r.col] = wrong; truth.wrongValue.push({ ...r, actual: wrong }); return;
  }
  if (i < 13 && EDITABLE[r.col]) {
    const opts = EDITABLE[r.col].filter(v => String(v) !== String(r.to) && String(v) !== String(r.from));
    if (opts.length) { const wrong = pick(opts); C[r.id][r.col] = wrong; truth.wrongValue.push({ ...r, actual: wrong }); return; }
  }
  C[r.id][r.col] = r.to; truth.applied.push(r);
});
newDoors.forEach((d, i) => { if (i < 2) { curr.push({ ...d }); truth.addedApplied.push(d['Door Number']); } else truth.addedPending.push(d['Door Number']); });
truth.removedApplied.push(removeIds[0]); truth.removedPending.push(removeIds[1]);
let currFinal = curr.filter(d => d['Door Number'] !== removeIds[0]);

// Accidental changes nobody asked for
const stairDoor = prev.find(d => d['Room Type'] === 'Stair' && d['Fire Rating'] === 'EI60' && !touched.has(d['Door Number'] + '|Fire Rating'));
const accidents = [
  { d: stairDoor, col: 'Fire Rating', to: 'EI30' },
  { d: prev.find(d => d['Room Type'] === 'Guest Room' && !touched.has(d['Door Number'] + '|Acoustic Rating (dB)')), col: 'Acoustic Rating (dB)', to: 30 },
  { d: prev.find((d, i) => i > 100 && d['Room Type'] === 'Stair' && d['Panic Hardware'] !== '—'), col: 'Panic Hardware', to: '—' },
  { d: prev[1200], col: 'Structural Opening Height (mm)', to: prev[1200]['Structural Opening Height (mm)'] - 40 },
  { d: prev[2500], col: 'Level', to: prev[2500]['Level'] === 'L05' ? 'L06' : 'L05' },
  { d: prev[3333], col: 'Leaf Finish', to: prev[3333]['Leaf Finish'] === 'HPL white' ? 'Oak veneer' : 'HPL white' },
];
for (const a of accidents) {
  const id = a.d['Door Number'];
  truth.unexpected.push({ id, col: a.col, from: C[id][a.col], to: a.to });
  C[id][a.col] = a.to;
}
// An unexpected extra door (duplicate copy of an existing one under a new number) and an unexpected deletion
const dupSrc = prev[4000];
const dupId = makeId(used, dupSrc['Level']);
currFinal.push({ ...C[dupSrc['Door Number']], 'Door Number': dupId });
truth.unexpectedAdded.push(dupId);
const lostId = prev.find((d, i) => i > 4100 && !removeIds.includes(d['Door Number']) && !requests.some(r => r.id === d['Door Number']))['Door Number'];
currFinal = currFinal.filter(d => d['Door Number'] !== lostId);
truth.unexpectedRemoved.push(lostId);

// ---------- write ----------
function toRows(doors, { title, columns = COLUMNS, noise = false } = {}) {
  const rows = [];
  if (title) rows.push([title]);
  rows.push([...columns]);
  for (const d of doors) {
    rows.push(columns.map(c => {
      let v = d[c];
      if (noise && v !== '' && v != null) {
        // formatting-only differences that must NOT show up as changes
        if (typeof v === 'number' && chance(0.02)) { truth.formattingNoise++; return v.toFixed(1); }
        if (typeof v === 'string' && /^EI\d+$/.test(v) && chance(0.05)) { truth.formattingNoise++; return v.replace('EI', 'EI '); }
        if (typeof v === 'string' && chance(0.003)) { truth.formattingNoise++; return v + ' '; }
      }
      return v === '' ? null : v;
    }));
  }
  return rows;
}
// The current export has a slightly different column order (as happens when someone edits the Revit schedule)
const currColumns = [...COLUMNS];
currColumns.splice(currColumns.indexOf('Fire Rating'), 1);
currColumns.splice(5, 0, 'Fire Rating');

const shuffleRows = rows => rows.map(r => [rnd(), r]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
writeXlsx(path.join(outDir, 'BIM_Doors_2026-W45.xlsx'), [{ name: 'Door Schedule', rows: toRows(prev, { title: 'Door Schedule — Revit export 2026-11-06' }) }]);
writeXlsx(path.join(outDir, 'BIM_Doors_2026-W46.xlsx'), [{ name: 'Door Schedule', rows: toRows(shuffleRows(currFinal), { title: 'Door Schedule — Revit export 2026-11-13', columns: currColumns, noise: true }) }]);
writeXlsx(path.join(outDir, 'Doors_Target.xlsx'), [{ name: 'Doors', rows: toRows(targetFinal) }]);
truth.requests = requests; truth.newDoors = newDoors.map(d => d['Door Number']); truth.removeIds = removeIds;
// Η «σωστή απάντηση» ΔΕΝ μπαίνει στο input, για να μην τη δει το agent.
fs.writeFileSync(path.resolve('doors', 'ground_truth.json'), JSON.stringify(truth, null, 2));

console.log(`Wrote ${N} doors × ${COLUMNS.length} parameters to ${outDir}`);
console.log(`requests: ${requests.length} cells (+${newDoors.length} new, -${removeIds.length} removed)`);
console.log(`in current BIM: applied ${truth.applied.length}, wrong ${truth.wrongValue.length}, pending ${truth.pending.length}, unexpected ${truth.unexpected.length} cells; formatting noise ${truth.formattingNoise}`);
