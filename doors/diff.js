// Door-schedule comparison engine. Deterministic code — no model involved.
// "The code does the counting, the model does the explaining."
import path from 'node:path';
import { readTable } from './xlsx.js';

const DEFAULTS = {
  keyColumn: null,            // header of the unique door code; auto-detected if null
  sheet: null,                // sheet name or index; first sheet if null
  emptyTokens: ['', '—', '–', '-', '--', 'n/a', 'na', 'none'], // all mean "no value"
  criticalPattern: /fire|ei\b|smoke|acoust|db\b|width|height|opening|panic|security|swing|handing|closer|clear|accessib|prm|ada|level/i,
};

const normHeader = h => String(h == null ? '' : h).replace(/\s+/g, ' ').trim().toLowerCase();

function canon(v, opts = DEFAULTS) {
  if (v == null) return '';
  let s = typeof v === 'number' ? String(v) : String(v).replace(/\s+/g, ' ').trim();
  if (opts.emptyTokens.includes(s.toLowerCase())) return '';
  if (/^[+-]?\d+(\.\d+)?$/.test(s)) s = String(Number(s)); // 900.0 -> 900
  return s;
}
// Looser form: differences that survive canon() but vanish here are formatting only (EI 60 vs EI60, case)
const loose = (v, opts) => canon(v, opts).replace(/\s+/g, '').toUpperCase();

// Βρίσκει το «μπλοκ» των επικεφαλίδων. Ένα BIM export έχει συνήθως μία γραμμή (ίσως με τίτλο από πάνω).
// Το αρχείο του υπευθύνου έχει πολλές: ομάδες (STRUCTURAL OPENING), υπο-στήλες (WIDTH/HEIGHT), μονάδες «(mm)».
// Επιστρέφει { start, end }: οι επικεφαλίδες είναι οι γραμμές start..end-1 και τα δεδομένα ξεκινούν στο end.
const isNum = v => typeof v === 'number' || (typeof v === 'string' && /^[+-]?\d+([.,]\d+)?$/.test(v.trim()));
const filled = r => (r || []).filter(c => c != null && String(c).trim() !== '');
function detectHeaderBlock(rows) {
  const lim = Math.min(rows.length, 30);
  let start = -1;
  for (let i = 0; i < lim; i++) {
    const strs = filled(rows[i]).filter(c => !isNum(c));
    if (strs.length >= 2) { start = i; break; }
  }
  if (start < 0) return { start: 0, end: 1 };
  // Τα δεδομένα αρχίζουν στην πρώτη γραμμή με αριθμούς (διαστάσεις κ.λπ.)
  for (let i = start + 1; i < lim; i++) {
    if (filled(rows[i]).filter(isNum).length >= 2) return { start, end: i };
  }
  // Πίνακας χωρίς αριθμούς: η γραμμή με τα περισσότερα κείμενα είναι η επικεφαλίδα
  let best = start, bestCount = -1;
  for (let i = start; i < Math.min(rows.length, 15); i++) {
    const n = filled(rows[i]).length;
    if (n > bestCount) { best = i; bestCount = n; }
  }
  return { start: best, end: best + 1 };
}

// Ενώνει τις γραμμές επικεφαλίδων σε ένα όνομα ανά στήλη: «STRUCTURAL OPENING (FROM FFL) WIDTH».
// Αγνοεί μονάδες («(mm)») και επαναλήψεις από ενωμένα κελιά.
const UNIT_ONLY = /^\(?\s*(mm|cm|m|m2|db|kg|%|-)\s*\)?$/i;
function composeHeaders(rows, { start, end }) {
  const width = Math.max(0, ...rows.slice(start, end).map(r => (r || []).length));
  const out = [];
  for (let c = 0; c < width; c++) {
    const parts = [];
    for (let r = start; r < end; r++) {
      const v = (rows[r] || [])[c];
      if (v == null) continue;
      const s = String(v).replace(/\s+/g, ' ').trim();
      if (!s || UNIT_ONLY.test(s)) continue;
      if (parts[parts.length - 1] !== s) parts.push(s);
    }
    out.push(parts.join(' '));
  }
  return out;
}

function detectKey(headers, dataRows) {
  // Πρώτα ονόματα που μοιάζουν με κωδικό πόρτας/στοιχείου, μετά γενικά (tag, mark, id, code).
  const hints = [
    /(door|window|θύρ|πόρτ|παράθ).*(number|no\.?|id|mark|code|tag|κωδ|αριθ)/i,
    /^(mark|id|tag|code|κωδικός)$/i,
    /\b(tag|mark)\b/i,
  ];
  const uniqueEnough = c => {
    const vals = dataRows.map(r => r[c]).filter(v => v != null && v !== '');
    return vals.length > dataRows.length * 0.9 && new Set(vals.map(String)).size >= vals.length * 0.98;
  };
  for (const hint of hints) {
    const byName = headers.findIndex((h, c) => hint.test(String(h || '').trim()) && uniqueEnough(c));
    if (byName >= 0) return byName;
  }
  for (let c = 0; c < headers.length; c++) {
    const vals = dataRows.map(r => r[c]).filter(v => v != null && v !== '');
    if (vals.length > dataRows.length * 0.9 && new Set(vals.map(String)).size === vals.length) return c;
  }
  return 0;
}

function loadSchedule(file, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const t = readTable(file, { sheet: opts.sheet == null ? undefined : opts.sheet });
  const rows = t.rows;
  const block = opts.headerRow != null ? { start: opts.headerRow, end: opts.headerRow + 1 } : detectHeaderBlock(rows);
  const h = block.start;
  const headers = composeHeaders(rows, block);
  const dataRows = rows.slice(block.end).filter(r => r && r.some(c => c != null && String(c).trim() !== ''));
  let keyIdx;
  if (opts.keyColumn) {
    keyIdx = headers.findIndex(x => normHeader(x) === normHeader(opts.keyColumn));
    if (keyIdx < 0) keyIdx = headers.findIndex(x => compactFull(x) === compactFull(opts.keyColumn));
    if (keyIdx < 0) throw new Error(`Key column "${opts.keyColumn}" not found in ${path.basename(file)}. Headers: ${headers.join(' | ')}`);
  } else keyIdx = detectKey(headers, dataRows);

  // optional header renames: { "My header": "BIM header" }
  const map = {};
  for (const [a, b] of Object.entries(opts.columnMap || {})) map[normHeader(a)] = b;
  const names = headers.map(x => (map[normHeader(x)] != null ? String(map[normHeader(x)]) : x));
  // Two columns can share a name apart from letter case (e.g. "BUILDING" and "building"): the second one
  // becomes "building (2)", the same way in every file, so they are never mixed up.
  const seenNames = new Map();
  names.forEach((x, i) => {
    const k = normHeader(x);
    if (!k) return;
    const n = (seenNames.get(k) || 0) + 1;
    seenNames.set(k, n);
    if (n > 1) names[i] = `${x} (${n})`;
  });

  const doors = new Map();
  const duplicates = [];
  let emptyKeys = 0;
  dataRows.forEach((r, i) => {
    const id = canon(r[keyIdx], opts);
    if (!id) { emptyKeys++; return; }
    if (doors.has(id)) { duplicates.push(id); return; }
    doors.set(id, { id, values: names.map((_, c) => r[c]), order: i });
  });
  return {
    file, name: path.basename(file), sheetName: t.sheetName, headerRow: h, headerRows: block.end - block.start,
    headers: names, originalHeaders: headers, keyIdx, keyHeader: names[keyIdx],
    doors, duplicates, emptyKeys, opts,
  };
}

// ---------- Ταίριασμα στηλών ανάμεσα σε δύο αρχεία ----------
// Από το πιο σίγουρο προς το πιο χαλαρό. Κάθε στήλη ταιριάζει το πολύ με μία, και ένα χαλαρό ταίριασμα
// γίνεται δεκτό μόνο αν είναι μοναδικό. Τα χαλαρά ταιριάσματα αναφέρονται ως «υποθέσεις».
//   1. ίδιο όνομα (χωρίς διαφορά σε κεφαλαία/κενά)
//   2. ίδιο χωρίς κενά και σημεία:          «DOOR TAG» = «DOORTAG», «HANDING DIN» = «HANDINGDIN»
//   3. αντιστοίχιση που όρισε ο χρήστης     (columnMap / doors-columns.json)
//   4. συνώνυμα                              «DOOR WIDTH» = «CLEAR OPENING WIDTH»
//   5. ίδιο χωρίς παρενθέσεις/μονάδες        «DOOR WIDTH (mm)» = «DOOR WIDTH»
//   6. όλες οι λέξεις του ενός, με τη σειρά, μέσα στο άλλο: «STRUCTURAL WIDTH» ⊂ «STRUCTURALOPENING (FROMFFL) WIDTH»
const compactFull = h => normHeader(h).replace(/[^a-z0-9α-ωάέήίόύώϊϋΐΰ]+/g, '');
// Without notes: text in brackets (also nested), "_txt" / "(text)" suffixes and units are dropped,
// so "DOOR CLOSER_txt" = "DOOR CLOSER" and "FIRE RATING (MIN.)" = "FIRE RATING".
const stripNotes = h => { let t = String(h == null ? '' : h); for (let i = 0; i < 3; i++) t = t.replace(/\([^()]*\)/g, ' '); return t.replace(/_txt\b/gi, ' ').replace(/\b(mm|cm|db|txt|text)\b/gi, ' '); };
const compactCore = h => compactFull(stripNotes(h));
const wordsOf = h => normHeader(stripNotes(h)).split(/[^a-z0-9α-ωάέήίόύώ]+/).filter(w => w.length > 2 && !['the', 'and', 'etc', 'from', 'ffl'].includes(w));

const SYNONYMS = [
  ['door width', 'clear opening width', 'clear width', 'καθαρό πλάτος'],
  ['door height', 'clear opening height', 'clear height', 'καθαρό ύψος'],
  ['structural width', 'structural opening width', 'κατασκευαστικό πλάτος'],
  ['structural height', 'structural opening height', 'κατασκευαστικό ύψος'],
  ['model', 'single/double', 'single/double etc.', 'single double etc', 'number of leaves'],
  ['function', 'external/internal', 'internal/external'],
  ['handing din', 'handing', 'swing direction', 'φορά'],
  ['fire rating', 'fire', 'fire resistance', 'πυραντοχή'],
  ['acoustic', 'acoustic rating', 'ακουστική'],
  ['required clear', 'required clear opening', 'req clear opening'],
  ['door type detail', 'door type detail drawing'],
  ['door tag', 'door number', 'door mark', 'mark'],
];
const synonymGroup = (h, extra = []) => {
  const keys = [compactFull(h), compactCore(h)];
  const groups = [...extra, ...SYNONYMS];
  for (let g = 0; g < groups.length; g++) {
    const forms = groups[g].map(compactFull);
    if (keys.some(k => forms.includes(k))) return g;
  }
  // ομάδα + υπο-στήλη: «PERFORMANCE CRITERIA FIRE RATING» → το τέλος του ονόματος ταιριάζει με συνώνυμο
  for (let g = 0; g < groups.length; g++) {
    const forms = groups[g].map(compactFull).filter(f => f.length >= 8);
    if (forms.some(f => keys[1].endsWith(f))) return g;
  }
  return -1;
};
function wordsInOrder(words, target) {
  let pos = 0;
  for (const w of words) { const i = target.indexOf(w, pos); if (i < 0) return false; pos = i + w.length; }
  return words.length > 0;
}

function alignColumns(a, b, opts = {}) {
  const ignore = new Set((opts.ignoreColumns || []).map(compactFull));
  const keep = x => normHeader(x.h) && !ignore.has(compactFull(x.h)) && !ignore.has(compactCore(x.h));
  const A = a.headers.map((h, i) => ({ h, i })).filter(keep);
  const B = b.headers.map((h, i) => ({ h, i })).filter(keep);
  const usedA = new Set(), usedB = new Set(), common = [], assumed = [];
  const userMap = new Map(Object.entries(opts.columnMap || {}).map(([x, y]) => [compactFull(x), compactFull(y)]));
  const extraSyn = opts.synonyms || [];
  const levels = [
    ['exact', x => normHeader(x)],
    ['spacing', x => compactFull(x)],
    ['user', null],
    ['synonym', x => { const g = synonymGroup(x, extraSyn); return g < 0 ? '' : 'g' + g; }],
    ['units', x => compactCore(x)],
  ];
  const take = (x, y, level) => {
    usedA.add(x.i); usedB.add(y.i);
    common.push({ name: a.headers[x.i], a: x.i, b: y.i, level });
    if (!['exact', 'spacing', 'user'].includes(level)) assumed.push({ a: a.headers[x.i], b: b.headers[y.i], how: level });
  };
  for (const [level, key] of levels) {
    if (level === 'user') {
      for (const x of A) if (!usedA.has(x.i)) {
        const want = userMap.get(compactFull(x.h));
        const y = want && B.find(y => !usedB.has(y.i) && compactFull(y.h) === want);
        if (y) take(x, y, 'user');
      }
      for (const y of B) if (!usedB.has(y.i)) {           // the user may write the mapping either way round
        const want = userMap.get(compactFull(y.h));
        const x = want && A.find(x => !usedA.has(x.i) && compactFull(x.h) === want);
        if (x) take(x, y, 'user');
      }
      continue;
    }
    const ka = new Map(), kb = new Map();
    for (const x of A) if (!usedA.has(x.i)) { const k = key(x.h); if (k) (ka.get(k) || ka.set(k, []).get(k)).push(x); }
    for (const y of B) if (!usedB.has(y.i)) { const k = key(y.h); if (k) (kb.get(k) || kb.set(k, []).get(k)).push(y); }
    for (const [k, xs] of ka) {
      const ys = kb.get(k);
      if (!ys) continue;
      if (level === 'exact' || level === 'spacing') { xs.forEach((x, n) => ys[n] && take(x, ys[n], level)); }
      else if (xs.length === 1 && ys.length === 1) take(xs[0], ys[0], level);
    }
  }
  // 6. λέξεις με τη σειρά: δεκτό μόνο αν το ταίριασμα είναι μοναδικό και από τις δύο πλευρές
  const fuzzy = (from, to, usedFrom, usedTo) => {
    const pairs = [];
    for (const x of from) if (!usedFrom.has(x.i)) {
      const w = wordsOf(x.h);
      if (!w.length) continue;
      const hits = to.filter(y => !usedTo.has(y.i) && wordsInOrder(w, compactFull(y.h)));
      if (hits.length === 1) pairs.push([x, hits[0]]);
    }
    return pairs;
  };
  const cand = [...fuzzy(A, B, usedA, usedB).map(([x, y]) => [x, y]), ...fuzzy(B, A, usedB, usedA).map(([y, x]) => [x, y])];
  const countA = new Map(), countB = new Map();
  for (const [x, y] of cand) { countA.set(x.i, (countA.get(x.i) || new Set()).add(y.i)); countB.set(y.i, (countB.get(y.i) || new Set()).add(x.i)); }
  for (const [x, y] of cand) {
    if (usedA.has(x.i) || usedB.has(y.i)) continue;
    if (countA.get(x.i).size === 1 && countB.get(y.i).size === 1) take(x, y, 'words');
  }
  const onlyA = A.filter(x => !usedA.has(x.i)).map(x => x.h);
  const onlyB = B.filter(y => !usedB.has(y.i)).map(y => y.h);
  common.sort((p, q) => p.a - q.a);
  return { common, onlyA, onlyB, assumed };
}

// Compare schedule A (before / reference) against B (after / to check)
function compare(A, B, options = {}) {
  const opts = { ...DEFAULTS, ...A.opts, ...options };
  const cols = alignColumns(A, B, opts);
  const changed = [];     // {id, col, a, b, critical}
  const added = [], removed = [];
  let formatOnly = 0;
  const formatSamples = [];
  for (const [id, db] of B.doors) if (!A.doors.has(id)) added.push(id);
  for (const [id, da] of A.doors) {
    const db = B.doors.get(id);
    if (!db) { removed.push(id); continue; }
    for (const c of cols.common) {
      if (c.a === A.keyIdx) continue;
      const va = da.values[c.a], vb = db.values[c.b];
      const ca = canon(va, opts), cb = canon(vb, opts);
      if (ca === cb) continue;
      if (loose(va, opts) === loose(vb, opts)) {
        formatOnly++;
        if (formatSamples.length < 5) formatSamples.push({ id, col: c.name, a: va, b: vb });
        continue;
      }
      changed.push({ id, col: c.name, a: ca, b: cb, critical: opts.criticalPattern.test(c.name) });
    }
  }
  return {
    a: { name: A.name, doors: A.doors.size, duplicates: A.duplicates, emptyKeys: A.emptyKeys },
    b: { name: B.name, doors: B.doors.size, duplicates: B.duplicates, emptyKeys: B.emptyKeys },
    keyHeader: B.keyHeader,
    columns: { compared: cols.common.length, onlyInA: cols.onlyA, onlyInB: cols.onlyB, assumedMatches: cols.assumed, orderChanged: cols.common.some((c, i) => c.a !== c.b) },
    added, removed, changed, formatOnly, formatSamples,
    changedDoors: new Set(changed.map(c => c.id)).size,
  };
}

// Weekly cycle: what was requested (prev -> target), what actually happened (prev -> curr),
// and what is still left to do (curr -> target).
function reconcile(prev, curr, target, options = {}) {
  const opts = { ...DEFAULTS, ...prev.opts, ...options };
  const requested = compare(prev, target, opts);
  const actual = compare(prev, curr, opts);
  const remaining = compare(curr, target, opts);
  const colIdx = (S, name) => S.headers.findIndex(h => normHeader(h) === normHeader(name));
  const valueIn = (S, id, col) => { const d = S.doors.get(id); const i = colIdx(S, col); return d && i >= 0 ? d.values[i] : undefined; };

  const reqKeys = new Set(requested.changed.map(r => r.id + '\u0000' + normHeader(r.col)));
  const applied = [], wrong = [], pending = [], unexpected = [];
  for (const r of requested.changed) {
    if (!curr.doors.has(r.id)) { pending.push({ ...r, now: '(door missing in BIM)', requested: r.b, was: r.a }); continue; }
    const now = valueIn(curr, r.id, r.col);
    const item = { id: r.id, col: r.col, was: r.a, requested: r.b, now: canon(now, opts), critical: r.critical };
    if (loose(now, opts) === loose(r.b, opts)) applied.push(item);
    else if (loose(now, opts) === loose(r.a, opts)) pending.push(item);
    else wrong.push(item);
  }
  for (const c of actual.changed) {
    if (reqKeys.has(c.id + '\u0000' + normHeader(c.col))) continue;
    if (requested.removed.includes(c.id)) continue;
    unexpected.push({ id: c.id, col: c.col, was: c.a, now: c.b, critical: c.critical });
  }
  const doors = {
    addedApplied: requested.added.filter(id => curr.doors.has(id)),
    addedPending: requested.added.filter(id => !curr.doors.has(id)),
    removedApplied: requested.removed.filter(id => !curr.doors.has(id)),
    removedPending: requested.removed.filter(id => curr.doors.has(id)),
    unexpectedAdded: actual.added.filter(id => !requested.added.includes(id)),
    unexpectedRemoved: actual.removed.filter(id => !requested.removed.includes(id)),
  };
  return { requested, actual, remaining, applied, wrong, pending, unexpected, doors };
}

// Βρίσκει μια στήλη σε ένα schedule με το ίδιο ταίριασμα που χρησιμοποιεί η σύγκριση
// (ακριβές όνομα, χωρίς κενά, συνώνυμα, χωρίς παρενθέσεις). Επιστρέφει τη θέση της ή -1.
function findColumn(S, name, opts = {}) {
  const want = [normHeader(name), compactFull(name), compactCore(name)];
  let i = S.headers.findIndex(h => normHeader(h) === want[0]);
  if (i < 0) i = S.headers.findIndex(h => compactFull(h) === want[1]);
  if (i < 0) {
    const g = synonymGroup(name, opts.synonyms || []);
    if (g >= 0) i = S.headers.findIndex(h => synonymGroup(h, opts.synonyms || []) === g);
  }
  if (i < 0 && want[2]) {
    const hits = S.headers.map((h, k) => [compactCore(h), k]).filter(([c]) => c === want[2]);
    if (hits.length === 1) i = hits[0][1];
  }
  return i;
}

export { loadSchedule, compare, reconcile, alignColumns, findColumn, canon, loose, normHeader, compactFull, DEFAULTS };
