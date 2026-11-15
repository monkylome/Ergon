// doors/rules.js: έλεγχοι κανόνων με κώδικα, σε ΚΑΘΕ πόρτα, ακόμα κι αν δεν άλλαξε τίποτα.
//
// Η σύγκριση βρίσκει τι άλλαξε. Οι κανόνες βρίσκουν τι είναι λάθος: πυράντοχη πόρτα χωρίς closer,
// καθαρό άνοιγμα που δεν βγαίνει από το κατασκευαστικό, push bar χωρίς μπάρα πανικού…
//
// Οι κανόνες είναι απλό JSON (όχι κώδικας), ώστε να τους διαβάζει και να τους διορθώνει ο υπεύθυνος:
//   doors/rules.default.json        → οι κανόνες που έρχονται με το Ergon
//   memory/schedule-rules.json      → οι κανόνες του έργου (προστίθενται με το εργαλείο add_check_rule)
//
// Μορφή κανόνα:
//   { "id": "fire-needs-closer", "title": "…", "critical": true,
//     "if":   { "column": "FIRE RATING", "notEmpty": true },
//     "then": { "column": "DOOR CLOSER", "equals": "YES" } }
// Συνθήκες (if / then): equals, in [..], notEmpty, empty, endsWith, startsWith,
//                       equalsColumn + offset (π.χ. DOOR WIDTH = STRUCTURAL WIDTH − 80)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canon, loose, findColumn } from "./diff.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.join(HERE, "rules.default.json");
const PROJECT_FILE = path.resolve("memory", "schedule-rules.json");

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fallback; } };

export function readRules() {
  const defaults = readJson(DEFAULT_FILE, { rules: [] }).rules || [];
  const project = readJson(PROJECT_FILE, { rules: [], disabled: [] });
  const disabled = new Set(project.disabled || []);
  const byId = new Map();
  for (const r of [...defaults, ...(project.rules || [])]) if (r && r.id) byId.set(r.id, r);   // the project's rules override the defaults
  return [...byId.values()].filter((r) => !disabled.has(r.id));
}

export function addRule(rule) {
  if (!rule || !rule.id || !rule.if || !rule.then || !rule.then.column) throw new Error("A rule needs id, if and then.column");
  const project = readJson(PROJECT_FILE, { rules: [], disabled: [] });
  project.rules = (project.rules || []).filter((r) => r.id !== rule.id).concat([rule]);
  project.disabled = (project.disabled || []).filter((x) => x !== rule.id);
  fs.mkdirSync(path.dirname(PROJECT_FILE), { recursive: true });
  if (fs.existsSync(PROJECT_FILE)) fs.copyFileSync(PROJECT_FILE, PROJECT_FILE.replace(/\.json$/, ".prev.json"));
  fs.writeFileSync(PROJECT_FILE, JSON.stringify(project, null, 2));
  return project;
}

export function disableRule(id) {
  const project = readJson(PROJECT_FILE, { rules: [], disabled: [] });
  project.disabled = [...new Set([...(project.disabled || []), id])];
  fs.mkdirSync(path.dirname(PROJECT_FILE), { recursive: true });
  fs.writeFileSync(PROJECT_FILE, JSON.stringify(project, null, 2));
  return project;
}

// Ελέγχει μια συνθήκη πάνω στη γραμμή μιας πόρτας. get(col) → η τιμή της στήλης.
function test(cond, get) {
  const v = get(cond.column);
  const c = canon(v), l = loose(v);
  if (cond.notEmpty) return c !== "";
  if (cond.empty) return c === "";
  if (cond.equals != null) return l === loose(cond.equals);
  if (cond.in) return cond.in.some((x) => loose(x) === l);
  if (cond.endsWith != null) return l.endsWith(loose(cond.endsWith));
  if (cond.startsWith != null) return l.startsWith(loose(cond.startsWith));
  if (cond.equalsColumn) {
    const other = Number(canon(get(cond.equalsColumn)));
    const me = Number(c);
    if (!Number.isFinite(other) || !Number.isFinite(me) || c === "") return true; // a value is missing: no judgement
    return Math.abs(me - (other + Number(cond.offset || 0))) <= Number(cond.tolerance || 0);
  }
  return true;
}
function expected(cond, get) {
  if (cond.equals != null) return String(cond.equals);
  if (cond.in) return cond.in.join(" / ");
  if (cond.notEmpty) return "(a value)";
  if (cond.empty) return "(empty)";
  if (cond.endsWith != null) return `…${cond.endsWith}`;
  if (cond.startsWith != null) return `${cond.startsWith}…`;
  if (cond.equalsColumn) {
    const other = Number(canon(get(cond.equalsColumn)));
    const off = Number(cond.offset || 0);
    return Number.isFinite(other) ? String(other + off) : "?";
  }
  return "";
}

// Τρέχει όλους τους κανόνες σε ένα schedule. Επιστρέφει { violations, skipped, checked }.
export function checkRules(S, where = "BIM", rules = readRules()) {
  const violations = [], skipped = [];
  let checked = 0;
  for (const rule of rules) {
    const cols = [rule.if?.column, rule.then.column, rule.if?.equalsColumn, rule.then.equalsColumn].filter(Boolean);
    const idx = Object.fromEntries(cols.map((c) => [c, findColumn(S, c)]));
    const missing = cols.filter((c) => idx[c] < 0);
    if (missing.length) { skipped.push({ rule: rule.id, missing }); continue; }
    checked++;
    for (const d of S.doors.values()) {
      const get = (c) => d.values[idx[c]];
      if (rule.if && !test(rule.if, get)) continue;
      if (test(rule.then, get)) continue;
      violations.push({
        rule: rule.id, title: rule.title || rule.id, where, door: d.id,
        column: S.headers[idx[rule.then.column]], actual: canon(get(rule.then.column)), expected: expected(rule.then, get),
        because: rule.if ? `${S.headers[idx[rule.if.column]]} ${canon(get(rule.if.column)) || "∅"}` : "",
        critical: !!rule.critical,
      });
    }
  }
  return { violations, skipped, checked, where };
}

export function rulesSummary(results, max = 40) {
  const all = results.flatMap((r) => r.violations);
  const byRule = {};
  for (const v of all) byRule[`${v.title} (${v.where})`] = (byRule[`${v.title} (${v.where})`] || 0) + 1;
  const sorted = [...all].sort((a, b) => (b.critical - a.critical) || a.door.localeCompare(b.door));
  return {
    rulesChecked: results[0]?.checked ?? 0,
    violations: all.length,
    byRule,
    items: sorted.slice(0, max).map((v) => ({ door: v.door, where: v.where, rule: v.title, column: v.column, actual: v.actual || "∅", expected: v.expected, because: v.because, critical: v.critical || undefined })),
    truncated: all.length > max,
    skippedRules: results.flatMap((r) => r.skipped.map((s) => `${s.rule} (${r.where}: missing ${s.missing.join(", ")})`)),
  };
}
