// doors/tools.js: εργαλεία για schedules (πόρτες, παράθυρα, εξοπλισμός…), φτιαγμένα στο hackathon πάνω στο Ergon.
//
// Η σύγκριση γίνεται ΜΕ ΚΩΔΙΚΑ (5.000 γραμμές × 50 στήλες σε ~2 δευτερόλεπτα).
// Το Excel με τα highlights γράφεται στο output. Στο μοντέλο πάνε ΜΟΝΟ οι διαφορές (λίγα KB).
// Οι αντιστοιχίσεις στηλών που μαθαίνει μένουν στο memory/schedule-columns.json (δες config.js).

import path from "node:path";
import fs from "node:fs";
import { loadSchedule, compare, reconcile } from "./diff.js";
import { compareReport, weeklyReport, compareSummary, weeklySummary, revitCsv } from "./report.js";
import { checkRules, rulesSummary, addRule, disableRule } from "./rules.js";
import { readColumnConfig, updateColumnConfig } from "./config.js";
import { saveLastCheck, readLastCheck, notifyTeams } from "./notify.js";
import { archiveWeekly, saveReport, projectName } from "./archive.js";

const INPUT_DIR = path.resolve("input");
const OUTPUT_DIR = path.resolve("output");
const inFile = (name) => {
  const f = path.join(INPUT_DIR, path.basename(String(name || "")));
  if (!fs.existsSync(f)) throw new Error(`There is no file "${path.basename(String(name || ""))}" in input. See the files with list_input_files.`);
  return f;
};
const stem = (f) => path.basename(f).replace(/\.[^.]+$/, "");
// Ρυθμίσεις: ό,τι έδωσε τώρα το μοντέλο υπερισχύει αυτών που έχουν αποθηκευτεί.
const opts = ({ key_column, sheet }) => {
  const c = readColumnConfig();
  return {
    columnMap: c.columnMap, ignoreColumns: c.ignoreColumns,
    ...((key_column || c.keyColumn) && { keyColumn: key_column || c.keyColumn }),
    ...(sheet && { sheet }),
  };
};
const RULE_NOTE =
  "ruleChecks are rule checks on EVERY door (not only changed ones): report the violations separately, critical ones first. " +
  "Violations with where = Target mean the manager's own \"correct\" schedule is inconsistent: say so clearly.";
const COLUMN_NOTE =
  "If columns.assumedMatches is not empty, those columns were matched by assumption (different names): list them under \"Assumptions\". " +
  "Columns in onlyInA/onlyInB were not compared: mention them.";

export const doorTools = [
  {
    name: "compare_door_schedules",
    description:
      "Compares two versions of a schedule (doors, windows, equipment; Excel/CSV, e.g. a Revit export) in the input folder. " +
      "Matches rows by their unique code (e.g. DOOR TAG) and columns by name, even if the name differs slightly (DOORTAG = DOOR TAG) " +
      "or the headers span several rows. Ignores formatting-only differences (2440 as text / as number, -- / empty, Yes / YES). " +
      "Writes a highlighted Excel to output (yellow = changed, red = critical change, green = new row, red row = removed). " +
      "Returns only the differences. Use it for schedules instead of compare_files.",
    parameters: {
      type: "object",
      properties: {
        old_file: { type: "string", description: "The old version, e.g. BIM_Doors_W45.xlsx" },
        new_file: { type: "string", description: "The new version, e.g. BIM_Doors_W46.xlsx" },
        key_column: { type: "string", description: "Optional: the column with the unique code (found automatically otherwise)" },
        sheet: { type: "string", description: "Optional: Excel sheet name" },
      },
      required: ["old_file", "new_file"],
    },
    async run(args) {
      const a = inFile(args.old_file), b = inFile(args.new_file);
      const o = opts(args);
      const A = loadSchedule(a, o), B = loadSchedule(b, o);
      const R = compare(A, B, o);
      const rules = [checkRules(B, stem(b))];
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const name = `Changes_${stem(a)}_vs_${stem(b)}.xlsx`;
      compareReport(path.join(OUTPUT_DIR, name), A, B, R, { a: stem(a), b: stem(b) }, rules);
      saveLastCheck({
        title: `Changes ${stem(a)} → ${stem(b)}`, report: path.join(OUTPUT_DIR, name), date: new Date().toISOString(),
        items: R.changed.map((x) => ({ category: "changed", door: x.id, param: x.col, was: x.a, now: x.b, critical: x.critical })),
        doorItems: [...R.added.map((id) => ({ door: id, text: "new" })), ...R.removed.map((id) => ({ door: id, text: "removed" }))],
        rules: rules.flatMap((r) => r.violations),
      });
      return `Highlighted Excel saved: output/${name}\n` +
        `The numbers below are exact (computed in code). Only the differences are shown. ${COLUMN_NOTE} ${RULE_NOTE}\n` +
        JSON.stringify({ ...compareSummary(R), ruleChecks: rulesSummary(rules) });
    },
  },
  {
    name: "weekly_door_check",
    description:
      "The weekly check of a schedule (e.g. doors). Takes three files from input: last week's BIM export, this week's BIM export " +
      "and the target (the manager's \"correct\" schedule, which may have a different layout and column names). Requests = differences between the target and last week's BIM. " +
      "For each request it says whether it was \"Done\", done with a \"Wrong value\" or \"Not done\", and it finds \"Unexpected\" changes nobody asked for. " +
      "Writes an Excel to output with Summary, Check, To do (BIM) (the list for the modellers), Rule checks and the coloured BIM, plus a CSV for Revit. Returns only the findings.",
    parameters: {
      type: "object",
      properties: {
        last_week_bim: { type: "string", description: "Last week's BIM export" },
        this_week_bim: { type: "string", description: "This week's BIM export" },
        target: { type: "string", description: "The \"correct\" schedule (target)" },
        key_column: { type: "string", description: "Optional: the column with the unique code" },
        sheet: { type: "string", description: "Optional: Excel sheet name" },
      },
      required: ["last_week_bim", "this_week_bim", "target"],
    },
    async run(args, ctx = {}) {
      const p = inFile(args.last_week_bim), c = inFile(args.this_week_bim), t = inFile(args.target);
      const o = opts(args);
      const P = loadSchedule(p, o), C = loadSchedule(c, o), T = loadSchedule(t, o);
      const W = reconcile(P, C, T, o);
      const rules = [checkRules(C, "BIM"), checkRules(T, "Target")];
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const name = `Weekly_check_${stem(c)}.xlsx`;
      weeklyReport(path.join(OUTPUT_DIR, name), P, C, T, W, {}, rules);
      const csv = `Revit_update_${stem(c)}.csv`;
      const csvRows = revitCsv(path.join(OUTPUT_DIR, csv), W);
      const item = (category) => (x) => ({ category, door: x.id, param: x.col, was: x.was, now: x.now, requested: x.requested, critical: !!x.critical });
      saveLastCheck({
        title: `Weekly door check · ${stem(c)}`, report: path.join(OUTPUT_DIR, name), date: new Date().toISOString(),
        items: [...W.unexpected.map(item("unexpected")), ...W.wrong.map(item("wrong")), ...W.pending.map(item("pending"))],
        doorItems: [
          ...W.doors.unexpectedAdded.map((id) => ({ door: id, text: "new door in BIM, not in target (not requested)" })),
          ...W.doors.unexpectedRemoved.map((id) => ({ door: id, text: "disappeared from BIM (not requested)" })),
          ...W.doors.addedPending.map((id) => ({ door: id, text: "new door not yet in BIM" })),
          ...W.doors.removedPending.map((id) => ({ door: id, text: "should have been removed, still in BIM" })),
        ],
        rules: rules.flatMap((r) => r.violations),
      });
      // Reports archive: this week's files, findings and (at the end of the run) Ergon's report, per project
      const summary = weeklySummary(W);
      const archived = archiveWeekly({ label: stem(c), files: [path.join(OUTPUT_DIR, name), path.join(OUTPUT_DIR, csv)], summary, rules,
        inputs: [["Last week's BIM export", p], ["This week's BIM export", c], ["Target (the correct schedule)", t]], startedBy: ctx.startedBy });
      saveLastCheck({ ...readLastCheck(), archiveDir: archived }); // notify_teams logs what it sent into this folder
      ctx.onFinish = (text) => saveReport(archived, text);
      return `Check Excel saved: output/${name}\n` +
        `Archived for project "${projectName()}" in reports/${projectName()}/${path.basename(archived)}/ (history.csv keeps one row per week)\n` +
        `File for import into Revit (${csvRows} rows: Mark, Parameter, Current, New): output/${csv}\n` +
        `The numbers below are exact (computed in code). Only the findings are shown. ${COLUMN_NOTE} ${RULE_NOTE}\n` +
        JSON.stringify({ ...summary, ruleChecks: rulesSummary(rules) });
    },
  },
  {
    name: "notify_teams",
    description:
      "Sends each project team (fire safety, architects, electrical, hardware…) ONLY the findings of the last check that concern its columns, " +
      "on Telegram, email and/or the team's own agent (A2A, e.g. the company's central agent for the manager), with the Excel attached. Teams are defined in teams.json. " +
      "With send=false it only shows what would be sent (preview, nothing sent). Sending (send=true) CANNOT be undone: " +
      "do it ONLY if the user gave permission at the start (ask_user) or a saved answer/rule allows it. Otherwise preview and say so.",
    parameters: {
      type: "object",
      properties: { send: { type: "boolean", description: "true = really send; false = preview only" } },
      required: ["send"],
    },
    async run({ send = false } = {}) {
      const r = await notifyTeams({ send: send === true });
      return (send ? "Sending result per team:\n" : "PREVIEW (nothing was sent):\n") + JSON.stringify(r);
    },
  },
  {
    name: "add_check_rule",
    description:
      "Adds (or disables) a rule that is checked in code on every door in every check. Use it when the user describes a rule " +
      "of the form \"if X then Y\" (e.g. \"stair doors must be FIRE RATING 90\", \"fire doors without a closer are wrong\"). " +
      "Format: if/then with column and one of: equals, in [..], notEmpty, empty, endsWith, startsWith, or equalsColumn + offset. " +
      "Example: {id:'stair-fire-90', title:'Stair doors must be FIRE 90', critical:true, if:{column:'ROOM NAME', equals:'STAIR'}, then:{column:'FIRE RATING', equals:'90'}}. " +
      "Write the columns with the names the check tools return. It applies from the next check.",
    parameters: {
      type: "object",
      properties: {
        rule: {
          type: "object",
          description: "The rule: id, title, critical, if {column,…}, then {column,…}",
          properties: {
            id: { type: "string" }, title: { type: "string" }, critical: { type: "boolean" },
            if: { type: "object", properties: { column: { type: "string" }, equals: { type: "string" }, in: { type: "array", items: { type: "string" } }, notEmpty: { type: "boolean" }, empty: { type: "boolean" }, endsWith: { type: "string" }, startsWith: { type: "string" } } },
            then: { type: "object", properties: { column: { type: "string" }, equals: { type: "string" }, in: { type: "array", items: { type: "string" } }, notEmpty: { type: "boolean" }, empty: { type: "boolean" }, endsWith: { type: "string" }, startsWith: { type: "string" }, equalsColumn: { type: "string" }, offset: { type: "number" } } },
          },
        },
        disable: { type: "string", description: "Optional: the id of a rule that should stop being checked" },
      },
    },
    async run({ rule, disable } = {}) {
      if (disable) { disableRule(String(disable)); return `Rule "${disable}" disabled.`; }
      addRule(rule);
      return `Rule "${rule.title || rule.id}" saved to memory/schedule-rules.json; it will be checked in every check.`;
    },
  },
  {
    name: "set_column_mapping",
    description:
      "Permanently saves how columns match between two schedules with different names (e.g. the manager's \"CLEAROPENING WIDTH\" = the BIM's \"DOOR WIDTH (mm)\"), " +
      "which columns to ignore, or which is the key column. Use it ONLY when the user asked for it or confirmed it (e.g. in their feedback), not for your own assumptions. " +
      "It applies from the next comparison on.",
    parameters: {
      type: "object",
      properties: {
        pairs: {
          type: "array",
          description: "Pairs of columns that are the same thing",
          items: { type: "object", properties: { a: { type: "string" }, b: { type: "string" } }, required: ["a", "b"] },
        },
        ignore: { type: "array", items: { type: "string" }, description: "Columns that should not be compared" },
        unignore: { type: "array", items: { type: "string" }, description: "Columns that should be compared again" },
        key_column: { type: "string", description: "The column with the unique code" },
      },
    },
    async run({ pairs, ignore, unignore, key_column } = {}) {
      const c = updateColumnConfig({ pairs, ignore, unignore, keyColumn: key_column });
      return "Saved to memory/schedule-columns.json:\n" + JSON.stringify(c);
    },
  },
];
