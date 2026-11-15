// doors/archive.js: the reports archive. Every weekly check is kept per project and per week, so there is a
// history of what Ergon found each time.
//
//   reports/<project>/history.csv                one row per check: done, wrong, not done, unexpected, rules…
//   reports/<project>/<date> <this week file>/   the Excel, the Revit CSV, findings.json, report.md and
//                                                notifications.md (who was told what, when, and through which channel)
//                                                and inputs.md (which files were checked, their fingerprint, who started it)
//
// The project name comes from PROJECT_NAME in .env (default "Demo project").
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve("reports");
const LIFE = /fire|smoke|panic/i;
const safe = (s) => String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Project";

export const projectName = () => safe(process.env.PROJECT_NAME || "Demo project");
export const projectDir = () => path.join(ROOT, projectName());

const HEADER = ["date", "check", "done", "wrong_value", "not_done", "unexpected", "doors_added_or_missing", "rule_violations", "life_safety", "to_do_in_bim", "folder"];
const csvCell = (v) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

// Called by weekly_door_check after it has written its files. Returns the week's folder.
export function archiveWeekly({ label, files, summary, rules, inputs = [], startedBy }) {
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Athens" }); // YYYY-MM-DD
  const folderName = safe(`${date} ${label}`);
  const dir = path.join(projectDir(), folderName);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) if (f && fs.existsSync(f)) fs.copyFileSync(f, path.join(dir, path.basename(f)));

  const d = summary.doors || {};
  const violations = rules.flatMap((r) => r.violations);
  const life = new Set([
    ...[...(summary.unexpected?.items || []), ...(summary.wrongValue?.items || []), ...(summary.notDone?.items || [])]
      .filter((x) => LIFE.test(x.param)).map((x) => x.door + "|" + x.param),
    ...violations.filter((v) => LIFE.test(v.column)).map((v) => v.door + "|" + v.column),
  ]);
  const row = {
    date, check: label,
    done: summary.done?.total ?? 0,
    wrong_value: summary.wrongValue?.total ?? 0,
    not_done: summary.notDone?.total ?? 0,
    unexpected: summary.unexpected?.total ?? 0,
    doors_added_or_missing: (d.unexpectedAdded || []).length + (d.unexpectedRemoved || []).length + (d.addedPending || []).length + (d.removedPending || []).length,
    rule_violations: violations.length,
    life_safety: life.size,
    to_do_in_bim: summary.stillToDoInBim ?? 0,
    folder: folderName,
  };
  writeInputs(dir, inputs, startedBy);
  fs.writeFileSync(path.join(dir, "findings.json"), JSON.stringify({ project: projectName(), ...row, summary, ruleViolations: violations }, null, 2));

  // history.csv: one row per check; running the same week again replaces its row
  const hist = path.join(projectDir(), "history.csv");
  let lines = fs.existsSync(hist) ? fs.readFileSync(hist, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter(Boolean).slice(1) : [];
  lines = lines.filter((l) => !l.endsWith("," + csvCell(folderName)));
  lines.push(HEADER.map((k) => csvCell(row[k])).join(","));
  fs.writeFileSync(hist, "﻿" + [HEADER.join(","), ...lines].join("\r\n") + "\r\n");
  return dir;
}

// inputs.md: what was received. Exactly which files were checked (a fingerprint proves the version) and who started the check.
function writeInputs(dir, inputs, startedBy) {
  const when = new Date().toLocaleString("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short" });
  const out = [
    `# Inputs · ${projectName()} · ${path.basename(dir)}`, "",
    `**Checked on:** ${when} (Athens time)  `,
    `**Started by:** ${startedBy || "Not recorded"}`, "",
    "| File | Role | Last changed | Size | Fingerprint (SHA-256) |", "|---|---|---|---|---|",
  ];
  for (const [role, file] of inputs) {
    if (!file || !fs.existsSync(file)) { out.push(`| ${path.basename(String(file || "?"))} | ${role} | missing | | |`); continue; }
    const st = fs.statSync(file);
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const changed = st.mtime.toLocaleString("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short" });
    const size = st.size < 1048576 ? Math.round(st.size / 1024) + " KB" : (st.size / 1048576).toFixed(1) + " MB";
    out.push(`| ${path.basename(file)} | ${role} | ${changed} | ${size} | \`${hash.slice(0, 16)}\` |`);
  }
  out.push("", "The fingerprint changes if even one cell of the file changes, so it shows exactly which version was checked.",
    "Who sent each file is not recorded yet: files arrive in the input folder by hand or from a shared folder.", "");
  fs.writeFileSync(path.join(dir, "inputs.md"), out.join("\n"));
}

// The agent's final report goes next to the week's files.
export function saveReport(dir, text) {
  if (dir && text && fs.existsSync(dir)) fs.writeFileSync(path.join(dir, "report.md"), String(text));
}

// notify_teams calls this after sending: one section per send, appended, so re-sends are kept too.
export function logNotifications(dir, results, messages) {
  if (!dir || !fs.existsSync(dir)) return null;
  const when = new Date().toLocaleString("en-GB", { timeZone: "Europe/Athens", dateStyle: "medium", timeStyle: "short" });
  const file = path.join(dir, "notifications.md");
  const out = [fs.existsSync(file) ? "" : `# Notifications · ${projectName()} · ${path.basename(dir)}\n`, `## Sent on ${when} (Athens time)\n`];
  out.push("| Team | Items | Critical | Sent via | Errors |", "|---|---|---|---|---|");
  for (const r of results) out.push(`| ${r.team} | ${r.items} | ${r.critical} | ${r.sent.join(", ") || "not sent"} | ${r.errors.join("; ").replace(/\|/g, "/") || ""} |`);
  for (const r of results) {
    if (!messages[r.team]) continue;
    out.push("", `### ${r.team}${r.sent.length ? "" : " (not sent)"}`, "", "```", messages[r.team], "```");
  }
  fs.appendFileSync(file, out.join("\n") + "\n\n");
  return file;
}

// For the page: every week of the project, newest first, with its numbers and files.
export function listArchive() {
  const dir = projectDir();
  const out = { project: projectName(), weeks: [] };
  const hist = path.join(dir, "history.csv");
  if (!fs.existsSync(hist)) return out;
  const rows = fs.readFileSync(hist, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  const head = rows.shift().split(",");
  for (const line of rows) {
    const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));
    const r = Object.fromEntries(head.map((k, i) => [k, cells[i]]));
    const folder = path.join(dir, r.folder || "");
    r.files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => !f.startsWith(".")) : [];
    out.weeks.push(r);
  }
  out.weeks.reverse();
  return out;
}

export const archiveRoot = ROOT;
