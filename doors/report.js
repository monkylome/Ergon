// Highlighted Excel reports + compact JSON summaries for the model.
import fs from 'node:fs';
import { writeXlsx } from './xlsx.js';
import { canon, normHeader } from './diff.js';

const h = v => ({ v, s: 'header' });
const findCol = (S, re) => S.headers.findIndex(x => re.test(String(x)));

function ctx(S) {
  const lv = findCol(S, /^level$|όροφ|floor/i);
  let zn = findCol(S, /^room name$|^zone$|περιοχ|area/i);
  return id => {
    const d = S.doors.get(id);
    return d ? [lv >= 0 ? canon(d.values[lv]) : '', zn >= 0 ? canon(d.values[zn]) : ''] : ['', ''];
  };
}
function widths(headers, extra = []) {
  return [...extra, ...headers.map(x => Math.min(Math.max(String(x).length * 0.9, 9), 28))];
}
function countBy(items, f) {
  const m = new Map();
  for (const x of items) m.set(f(x), (m.get(f(x)) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}

// A full copy of schedule S with two status columns in front and coloured cells.
// cellStyle(id, colName) -> style name or null; status(id) -> [text, style]; note(id) -> string
// extraRows: [{values (aligned to S.headers), status, style, note}] appended at the bottom (e.g. removed doors)
function scheduleSheet(name, S, { cellStyle, status, note, extraRows = [] }) {
  const rows = [[h('Δ Status'), h('Δ Details'), ...S.headers.map(h)]];
  const ordered = [...S.doors.values()].sort((a, b) => a.order - b.order);
  for (const d of ordered) {
    const [st, sst] = status(d.id);
    rows.push([st ? { v: st, s: sst } : '', note(d.id) || '', ...d.values.map((v, i) => {
      const s = cellStyle(d.id, S.headers[i]);
      return s ? { v: v == null ? '' : v, s } : v;
    })]);
  }
  for (const x of extraRows) rows.push([{ v: x.status, s: x.style }, x.note || '', ...x.values.map(v => ({ v: v == null ? '' : v, s: x.style }))]);
  return { name, rows, freeze: { row: 1, col: 2 + (S.keyIdx === 0 ? 1 : 0) }, autoFilter: { row: 0 }, colWidths: widths(S.headers, [12, 40]) };
}

// Map values of a door in schedule A onto the columns of schedule B
function remap(A, B, id) {
  const d = A.doors.get(id);
  const idx = new Map(A.headers.map((x, i) => [normHeader(x), i]));
  return B.headers.map(x => { const i = idx.get(normHeader(x)); return i == null ? '' : d.values[i]; });
}

function legend(rows, items) {
  rows.push([], [{ v: 'Legend', s: 'bold' }]);
  for (const [style, text] of items) rows.push([{ v: '', s: style }, text]);
}


// ---------- Rule checks (doors/rules.js) ----------
function rulesSheet(results, ctxBy) {
  const rows = [[h('Where'), h('Door'), h('Level'), h('Room'), h('Rule'), h('Parameter'), h('Value'), h('Expected'), h('Because'), h('Critical')]];
  const all = results.flatMap(r => r.violations.map(v => ({ ...v })));
  all.sort((a, b) => (b.critical - a.critical) || a.where.localeCompare(b.where) || a.door.localeCompare(b.door));
  for (const v of all) {
    const w = (ctxBy[v.where] || (() => ['', '']))(v.door);
    rows.push([v.where, v.door, ...w, { v: v.title, s: v.critical ? 'critical' : 'warn' }, v.column, v.actual || '∅', { v: v.expected, s: 'ok' }, v.because, v.critical ? 'Yes' : '']);
  }
  if (all.length === 0) rows.push(['', '✓ No rule violations']);
  const skipped = results.flatMap(r => r.skipped.map(sk => [r.where, '', '', '', { v: `Rule skipped: ${sk.rule}`, s: 'muted' }, `missing column: ${sk.missing.join(', ')}`]));
  if (skipped.length) rows.push([], ...skipped);
  return { name: 'Rule checks', rows, freeze: { row: 1, col: 0 }, autoFilter: { row: 0 }, colWidths: [9, 11, 7, 18, 36, 26, 14, 14, 30, 8] };
}
function rulesSummaryRows(summary, results) {
  if (!results.length) return;
  const n = results.reduce((s, r) => s + r.violations.length, 0);
  summary.push([], [{ v: 'Rule checks (every door, even unchanged)', s: 'bold' }]);
  for (const r of results) summary.push([{ v: `Violations in ${r.where}`, s: r.violations.length ? 'bad' : 'ok' }, r.violations.length, `${r.checked} rules checked`]);
  if (n) summary.push(['', 'see sheet "Rule checks"']);
}

// ---------- mode 1: compare two versions ----------
function compareReport(file, A, B, R, labels = {}, rules = []) {
  const la = labels.a || 'Before', lb = labels.b || 'After';
  const where = ctx(B), whereA = ctx(A);
  const byCell = new Map(R.changed.map(c => [c.id + '\u0000' + normHeader(c.col), c]));
  const byDoor = new Map();
  for (const c of R.changed) (byDoor.get(c.id) || byDoor.set(c.id, []).get(c.id)).push(c);
  const addedSet = new Set(R.added);

  const summary = [[{ v: labels.title || 'Door schedule comparison', s: 'title' }], [],
    ['Before', `${la}: ${R.a.name}`], ['After', `${lb}: ${R.b.name}`], ['Key column', R.keyHeader], [],
    [{ v: 'Result', s: 'bold' }],
    ['Doors before', R.a.doors], ['Doors after', R.b.doors],
    [{ v: 'New doors', s: 'added' }, R.added.length],
    [{ v: 'Removed doors', s: 'removed' }, R.removed.length],
    [{ v: 'Doors with changes', s: 'changed' }, R.changedDoors],
    [{ v: 'Changed values', s: 'changed' }, R.changed.length],
    [{ v: 'Critical changed values', s: 'critical' }, R.changed.filter(c => c.critical).length],
    [{ v: 'Formatting-only differences (ignored)', s: 'muted' }, R.formatOnly],
    ['Parameters compared', R.columns.compared],
  ];
  if (R.columns.onlyInA.length) summary.push([{ v: 'Columns missing in after', s: 'bad' }, R.columns.onlyInA.join(', ')]);
  if (R.columns.onlyInB.length) summary.push([{ v: 'New columns in after', s: 'warn' }, R.columns.onlyInB.join(', ')]);
  for (const m of R.columns.assumedMatches || []) summary.push([{ v: 'Column matched by ' + m.how, s: 'warn' }, `${m.a}  ↔  ${m.b}`]);
  if (R.columns.orderChanged) summary.push([{ v: 'Column order changed', s: 'muted' }, 'yes (handled, columns matched by name)']);
  if (R.b.duplicates.length) summary.push([{ v: 'Duplicate door codes', s: 'bad' }, R.b.duplicates.join(', ')]);
  summary.push([], [{ v: 'Changes by parameter', s: 'bold' }], [h('Parameter'), h('Changes')]);
  for (const [p, n] of countBy(R.changed, c => c.col)) summary.push([p, n]);
  rulesSummaryRows(summary, rules);
  legend(summary, [['changed', 'Changed value'], ['critical', 'Changed critical value (fire, acoustic, dimensions, …)'], ['added', 'New door'], ['removed', 'Removed door (shown with its old values)']]);

  const doors = scheduleSheet(lb, B, {
    cellStyle: (id, col) => addedSet.has(id) ? 'added' : (c => (c ? (c.critical ? 'critical' : 'changed') : null))(byCell.get(id + '\u0000' + normHeader(col))),
    status: id => addedSet.has(id) ? ['NEW', 'added'] : byDoor.has(id) ? ['CHANGED', byDoor.get(id).some(c => c.critical) ? 'critical' : 'changed'] : ['', null],
    note: id => (byDoor.get(id) || []).map(c => `${c.col}: ${c.a || '∅'} → ${c.b || '∅'}`).join('; '),
    extraRows: R.removed.map(id => ({ values: remap(A, B, id), status: 'REMOVED', style: 'removed', note: `Not in ${lb}` })),
  });
  doors.tabSelected = false;

  const changes = [[h('Type'), h('Door'), h('Level'), h('Room'), h('Parameter'), h(la), h(lb), h('Critical')]];
  const sorted = [...R.changed].sort((x, y) => (y.critical - x.critical) || x.id.localeCompare(y.id));
  for (const c of sorted) changes.push([{ v: 'CHANGED', s: c.critical ? 'critical' : 'changed' }, c.id, ...where(c.id), c.col, c.a || '∅', c.b || '∅', c.critical ? 'Yes' : '']);
  for (const id of R.added) changes.push([{ v: 'NEW', s: 'added' }, id, ...where(id), '(whole door)', '', 'added', '']);
  for (const id of R.removed) changes.push([{ v: 'REMOVED', s: 'removed' }, id, ...whereA(id), '(whole door)', 'existed', '', '']);

  writeXlsx(file, [
    { name: 'Summary', rows: summary, colWidths: [38, 60], tabSelected: true },
    { name: 'Changes', rows: changes, freeze: { row: 1, col: 0 }, autoFilter: { row: 0 }, colWidths: [11, 12, 8, 9, 30, 26, 26, 9] },
    ...(rules.length ? [rulesSheet(rules, { [rules[0].where]: where })] : []),
    doors,
  ]);
}

// ---------- mode 2: weekly check (requested vs. actual) ----------
const CAT = {
  unexpected: ['⚠ Unexpected', 'critical', 'Changed in BIM but nobody requested it — revert or confirm'],
  wrong: ['✗ Wrong value', 'bad', 'Changed, but not to the requested value'],
  pending: ['⏳ Not done', 'warn', 'Requested but not changed in BIM'],
  applied: ['✓ Done', 'ok', 'Requested and applied correctly'],
};

function weeklyReport(file, prev, curr, target, W, labels = {}, rules = []) {
  const where = ctx(curr), whereP = ctx(prev), whereT = ctx(target);
  const D = W.doors;
  const crit = [...W.unexpected, ...W.wrong].filter(x => x.critical);
  const summary = [[{ v: labels.title || 'Weekly door check — BIM vs. requested changes', s: 'title' }], [],
    ['Last week BIM', prev.name], ['This week BIM', curr.name], ['Target schedule', target.name], [],
    [{ v: 'Requested changes (last week BIM → target)', s: 'bold' }],
    ['Values', W.requested.changed.length], ['New doors', W.requested.added.length], ['Doors to remove', W.requested.removed.length], [],
    [{ v: 'What happened in this week’s BIM', s: 'bold' }],
    [{ v: CAT.applied[0], s: 'ok' }, W.applied.length + D.addedApplied.length + D.removedApplied.length, 'values + doors'],
    [{ v: CAT.wrong[0], s: 'bad' }, W.wrong.length],
    [{ v: CAT.pending[0], s: 'warn' }, W.pending.length + D.addedPending.length + D.removedPending.length, 'values + doors'],
    [{ v: CAT.unexpected[0], s: 'critical' }, W.unexpected.length + D.unexpectedAdded.length + D.unexpectedRemoved.length, 'values + doors'],
    [{ v: 'Formatting-only differences (ignored)', s: 'muted' }, W.actual.formatOnly], [],
    [{ v: 'Still to do in BIM (this week BIM → target)', s: 'bold' }, W.remaining.changed.length + W.remaining.added.length + W.remaining.removed.length, 'see sheet "To do (BIM)"'],
  ];
  if (crit.length) {
    summary.push([], [{ v: 'Critical — check first', s: 'bold' }], [h('Door'), h('Issue'), h('Parameter'), h('Was'), h('Now'), h('Requested')]);
    for (const x of crit) summary.push([x.id, { v: W.unexpected.includes(x) ? CAT.unexpected[0] : CAT.wrong[0], s: W.unexpected.includes(x) ? 'critical' : 'bad' }, x.col, x.was || '∅', x.now || '∅', x.requested == null ? '—' : x.requested || '∅']);
  }
  const doorIssues = [
    ...D.unexpectedAdded.map(id => [id, 'New door in BIM that is not in the target']),
    ...D.unexpectedRemoved.map(id => [id, 'Door disappeared from BIM, but it is in the target']),
    ...D.addedPending.map(id => [id, 'New door in target not yet in BIM']),
    ...D.removedPending.map(id => [id, 'Door should have been removed but is still in BIM']),
  ];
  if (doorIssues.length) {
    summary.push([], [{ v: 'Whole-door issues', s: 'bold' }], [h('Door'), h('Issue')]);
    for (const r of doorIssues) summary.push(r);
  }
  rulesSummaryRows(summary, rules);
  const colInfo = W.requested.columns;
  if (colInfo.assumedMatches.length || colInfo.onlyInA.length || colInfo.onlyInB.length) {
    summary.push([], [{ v: 'Columns: BIM ↔ target', s: 'bold' }], ['Compared', colInfo.compared]);
    if (colInfo.assumedMatches.length) {
      summary.push([h('BIM column'), h('Target column'), h('Matched by')]);
      for (const m of colInfo.assumedMatches) summary.push([m.a, { v: m.b, s: 'warn' }, m.how]);
    }
    if (colInfo.onlyInA.length) summary.push([{ v: 'Only in BIM (not compared)', s: 'muted' }, colInfo.onlyInA.join(', ')]);
    if (colInfo.onlyInB.length) summary.push([{ v: 'Only in target (not compared)', s: 'muted' }, colInfo.onlyInB.join(', ')]);
  }
  legend(summary, Object.values(CAT).map(([t, s, d]) => [s, `${t}: ${d}`]));

  // Check sheet: one row per item
  const check = [[h('Result'), h('Door'), h('Level'), h('Room'), h('Parameter'), h('Last week BIM'), h('Requested'), h('This week BIM'), h('Critical'), h('Action')]];
  const push = (cat, x, action) => check.push([{ v: CAT[cat][0], s: CAT[cat][1] }, x.id, ...where(x.id), x.col, x.was || '∅', x.requested == null ? '—' : x.requested || '∅', x.now || '∅', x.critical ? 'Yes' : '', action]);
  const byCrit = a => [...a].sort((x, y) => (y.critical - x.critical) || x.id.localeCompare(y.id));
  byCrit(W.unexpected).forEach(x => push('unexpected', x, 'Revert in BIM or update target'));
  byCrit(W.wrong).forEach(x => push('wrong', x, 'Correct value in BIM'));
  byCrit(W.pending).forEach(x => push('pending', x, 'Re-send to modeller'));
  byCrit(W.applied).forEach(x => push('applied', x, ''));
  const doorRow = (cat, id, w, text, action) => check.push([{ v: CAT[cat][0], s: CAT[cat][1] }, id, ...w(id), '(whole door)', '', '', text, '', action]);
  D.unexpectedAdded.forEach(id => doorRow('unexpected', id, where, 'added, not in target', 'Remove from BIM or add to target'));
  D.unexpectedRemoved.forEach(id => doorRow('unexpected', id, whereP, 'missing', 'Restore in BIM'));
  D.addedPending.forEach(id => doorRow('pending', id, whereT, 'not yet added', 'Add to BIM'));
  D.removedPending.forEach(id => doorRow('pending', id, where, 'still present', 'Remove from BIM'));
  D.addedApplied.forEach(id => doorRow('applied', id, where, 'added', ''));
  D.removedApplied.forEach(id => doorRow('applied', id, whereP, 'removed', ''));

  // This week BIM, coloured by category
  const cellCat = new Map();
  for (const [cat, list] of [['applied', W.applied], ['pending', W.pending], ['wrong', W.wrong], ['unexpected', W.unexpected]]) {
    for (const x of list) cellCat.set(x.id + '\u0000' + normHeader(x.col), cat);
  }
  const doorCat = new Map();
  const rank = { applied: 1, pending: 2, wrong: 3, unexpected: 4 };
  for (const [k, cat] of cellCat) { const id = k.split('\u0000')[0]; if (!doorCat.has(id) || rank[cat] > rank[doorCat.get(id)]) doorCat.set(id, cat); }
  const notes = new Map();
  const addNote = (id, s) => notes.set(id, (notes.get(id) ? notes.get(id) + '; ' : '') + s);
  W.unexpected.forEach(x => addNote(x.id, `⚠ ${x.col}: ${x.was || '∅'} → ${x.now || '∅'} (not requested)`));
  W.wrong.forEach(x => addNote(x.id, `✗ ${x.col}: is ${x.now || '∅'}, requested ${x.requested || '∅'}`));
  W.pending.forEach(x => addNote(x.id, `⏳ ${x.col}: still ${x.now || '∅'}, requested ${x.requested || '∅'}`));
  W.applied.forEach(x => addNote(x.id, `✓ ${x.col}: ${x.was || '∅'} → ${x.now || '∅'}`));
  const ua = new Set(D.unexpectedAdded), aa = new Set(D.addedApplied), rp = new Set(D.removedPending);
  const bim = scheduleSheet('This week BIM', curr, {
    cellStyle: (id, col) => ua.has(id) ? 'critical' : aa.has(id) ? 'ok' : rp.has(id) ? 'warn' : (c => (c ? CAT[c][1] : null))(cellCat.get(id + '\u0000' + normHeader(col))),
    status: id => ua.has(id) ? [CAT.unexpected[0], 'critical'] : aa.has(id) ? ['✓ New door', 'ok'] : rp.has(id) ? ['⏳ To remove', 'warn'] : doorCat.has(id) ? [CAT[doorCat.get(id)][0], CAT[doorCat.get(id)][1]] : ['', null],
    note: id => ua.has(id) ? 'New door in BIM, not in target' : rp.has(id) ? 'Should have been removed' : notes.get(id),
    extraRows: D.unexpectedRemoved.map(id => ({ values: remap(prev, curr, id), status: '⚠ Missing', style: 'critical', note: 'Disappeared from BIM (last week values)' })),
  });

  // To do: what must change in BIM so it matches the target
  const reason = new Map();
  W.pending.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Not done last week'));
  W.wrong.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Wrong value applied'));
  W.unexpected.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Unrequested change — revert'));
  const todo = [[h('Door'), h('Level'), h('Room'), h('Parameter'), h('BIM now'), h('Should be'), h('Critical'), h('Reason')]];
  for (const c of [...W.remaining.changed].sort((x, y) => (y.critical - x.critical) || x.id.localeCompare(y.id))) {
    todo.push([c.id, ...where(c.id), c.col, c.a || '∅', { v: c.b || '∅', s: c.critical ? 'critical' : 'changed' }, c.critical ? 'Yes' : '', reason.get(c.id + '\u0000' + normHeader(c.col)) || 'Target changed']);
  }
  W.remaining.added.forEach(id => todo.push([id, ...whereT(id), '(whole door)', 'missing', { v: 'add door', s: 'added' }, '', D.unexpectedRemoved.includes(id) ? 'Disappeared — restore' : 'New door']));
  W.remaining.removed.forEach(id => todo.push([id, ...where(id), '(whole door)', 'present', { v: 'remove door', s: 'removed' }, '', D.unexpectedAdded.includes(id) ? 'Unrequested new door' : 'Requested removal']));

  writeXlsx(file, [
    { name: 'Summary', rows: summary, colWidths: [34, 22, 28, 20, 20, 20], tabSelected: true },
    { name: 'Check', rows: check, freeze: { row: 1, col: 0 }, autoFilter: { row: 0 }, colWidths: [15, 11, 7, 8, 28, 22, 22, 22, 8, 32] },
    { name: 'To do (BIM)', rows: todo, freeze: { row: 1, col: 0 }, autoFilter: { row: 0 }, colWidths: [11, 7, 8, 28, 22, 22, 8, 28] },
    ...(rules.length ? [rulesSheet(rules, { BIM: where, Target: whereT })] : []),
    bim,
  ]);
}

// ---------- Αρχείο για εισαγωγή στο Revit (Dynamo / SheetLink κ.λπ.) ----------
// Μία γραμμή ανά τιμή που πρέπει να αλλάξει στο μοντέλο: κωδικός, παράμετρος, τωρινή και σωστή τιμή.
// Οι ολόκληρες πόρτες (προσθήκη/αφαίρεση) γράφονται με Parameter = «(whole door)».
function revitCsv(file, W) {
  const esc = v => { const t = String(v == null ? '' : v); return /[",\n;]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const rows = [['Mark', 'Parameter', 'Current value', 'New value', 'Reason']];
  const reason = new Map();
  W.pending.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Not done last week'));
  W.wrong.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Wrong value applied'));
  W.unexpected.forEach(x => reason.set(x.id + '\u0000' + normHeader(x.col), 'Unrequested change - revert'));
  for (const c of W.remaining.changed) rows.push([c.id, c.col, c.a, c.b, reason.get(c.id + '\u0000' + normHeader(c.col)) || 'Target changed']);
  for (const id of W.remaining.added) rows.push([id, '(whole door)', '', 'ADD', W.doors.unexpectedRemoved.includes(id) ? 'Disappeared - restore' : 'New door']);
  for (const id of W.remaining.removed) rows.push([id, '(whole door)', '', 'REMOVE', W.doors.unexpectedAdded.includes(id) ? 'Unrequested new door' : 'Requested removal']);
  fs.writeFileSync(file, '﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n') + '\r\n', 'utf8');
  return rows.length - 1;
}

// ---------- compact summaries for the model (only differences, never the full table) ----------
function trim(list, n, f) { return { total: list.length, items: list.slice(0, n).map(f), truncated: list.length > n }; }
const cell = x => ({ door: x.id, param: x.col, was: x.was ?? x.a, now: x.now ?? x.b, requested: x.requested, critical: x.critical || undefined });

function compareSummary(R, max = 60) {
  const crit = R.changed.filter(c => c.critical);
  return {
    files: { before: R.a.name, after: R.b.name }, key: R.keyHeader,
    doors: { before: R.a.doors, after: R.b.doors, added: R.added, removed: R.removed, withChanges: R.changedDoors },
    changedValues: R.changed.length, formattingOnlyIgnored: R.formatOnly,
    byParameter: Object.fromEntries(countBy(R.changed, c => c.col)),
    columns: R.columns, duplicates: R.b.duplicates,
    critical: trim(crit, max, cell),
    other: trim(R.changed.filter(c => !c.critical), Math.max(0, max - crit.length), cell),
  };
}
function weeklySummary(W, max = 60) {
  return {
    requested: { values: W.requested.changed.length, newDoors: W.requested.added.length, removeDoors: W.requested.removed.length },
    unexpected: trim(W.unexpected, max, cell), wrongValue: trim(W.wrong, max, cell), notDone: trim(W.pending, max, cell),
    done: { total: W.applied.length },
    doors: W.doors, formattingOnlyIgnored: W.actual.formatOnly,
    targetColumns: { compared: W.requested.columns.compared, assumedMatches: W.requested.columns.assumedMatches, onlyInBim: W.requested.columns.onlyInA, onlyInTarget: W.requested.columns.onlyInB },
    stillToDoInBim: W.remaining.changed.length + W.remaining.added.length + W.remaining.removed.length,
  };
}

export { compareReport, weeklyReport, compareSummary, weeklySummary, revitCsv };
