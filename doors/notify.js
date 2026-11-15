// doors/notify.js: στέλνει σε κάθε ομάδα ΜΟΝΟ τα ευρήματα που την αφορούν, σε Telegram και/ή email.
//
// Ποια ομάδα βλέπει ποιες στήλες, και πού θέλει την ενημέρωση, ορίζεται στο teams.json
// (δες teams.example.json). Τα κλειδιά (bot token, κωδικός email) είναι στο .env.
//
// Χωρίς εξωτερικές βιβλιοθήκες: το Telegram είναι απλές κλήσεις HTTPS, το email γίνεται με SMTP πάνω από TLS.

import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import net from "node:net";
import { compactFull } from "./diff.js";
import { sendTelegram, telegramChats } from "../telegram.js";
import { logNotifications } from "./archive.js";

const TEAMS_FILE = path.resolve("teams.json");
const LAST_CHECK = path.resolve("output", "last_check.json");

// ---------- Ομάδες ----------
export function readTeams() {
  if (!fs.existsSync(TEAMS_FILE)) {
    throw new Error("teams.json is missing. Copy teams.example.json to teams.json and add your teams.");
  }
  const t = JSON.parse(fs.readFileSync(TEAMS_FILE, "utf8"));
  return (t.teams || []).filter((x) => x && x.name);
}

const core = (h) => compactFull(String(h).replace(/\([^)]*\)/g, " "));
function teamWants(team, param) {
  const cols = team.columns || [];
  if (cols.includes("*")) return true;
  if (!param) return false;
  return cols.some((c) => compactFull(c) === compactFull(param) || core(c) === core(param));
}

// Χωρίζει τα ευρήματα του τελευταίου ελέγχου ανά ομάδα.
export function groupByTeam(check, teams) {
  // Οι παραβάσεις κανόνων γίνονται κι αυτές ευρήματα. Όσες είναι ήδη στις αλλαγές (ίδια πόρτα, ίδια στήλη) δεν επαναλαμβάνονται.
  const seen = new Set(check.items.map((x) => x.door + "|" + compactFull(x.param)));
  const ruleItems = (check.rules || [])
    .filter((v) => !seen.has(v.door + "|" + compactFull(v.column)))
    .map((v) => ({ category: "rule", door: v.door, param: v.column, now: v.actual, requested: v.expected, because: v.because, where: v.where, critical: v.critical }));
  const all = [...check.items, ...ruleItems];
  return teams.map((team) => {
    const isAll = (team.columns || []).includes("*");
    // Ασυνέπειες στο ίδιο το target αφορούν τον υπεύθυνο, όχι τις ομάδες
    const items = all.filter((x) => teamWants(team, x.param) && (x.where !== "Target" || isAll));
    const doors = team.doors || (team.columns || []).includes("*") ? check.doorItems : [];
    return { team, items, doors };
  });
}

// ---------- Το μήνυμα ----------
const ICON = { unexpected: "⚠️", wrong: "✗", pending: "⏳", changed: "•", rule: "⛔" };
const LABEL = { unexpected: "not requested", wrong: "wrong value", pending: "not done", changed: "changed", rule: "rule" };
const LIFE = /fire|smoke|panic/i;
function lines(g, check) {
  const out = [];
  const sorted = [...g.items].sort((a, b) => (b.critical - a.critical) || (a.category === "unexpected" ? -1 : 1));
  // Πυραντοχή, καπνός, μπάρα πανικού: πρώτα, σε δική τους ενότητα, όπως στην αναφορά
  const life = sorted.filter((x) => LIFE.test(x.param));
  const rest = sorted.filter((x) => !LIFE.test(x.param));
  if (life.length) out.push("🛑 LIFE SAFETY – STOP (fire consultant approval needed)");
  for (const x of [...life, ...(life.length && rest.length ? [null] : []), ...rest]) {
    if (x === null) { out.push("", "Other findings"); continue; }
    const mark = x.critical ? "🔴" : ICON[x.category] || "•";
    if (x.category === "rule") {
      out.push(`${x.critical ? "🔴" : "⛔"} ${x.door} · ${x.param}: ${x.now || "∅"}, should be ${x.requested} (rule: ${x.because}${x.where === "Target" ? ", in YOUR target schedule" : ""})`);
      continue;
    }
    const detail = x.category === "pending"
      ? `still ${x.now || "∅"}, requested ${x.requested || "∅"}`
      : x.category === "wrong"
        ? `${x.now || "∅"} instead of ${x.requested || "∅"}`
        : `${x.was || "∅"} → ${x.now || "∅"}`;
    out.push(`${mark} ${x.door} · ${x.param}: ${detail} (${LABEL[x.category]})`);
  }
  for (const d of g.doors) out.push(`🚪 ${d.door}: ${d.text}`);
  return out;
}
export function buildMessage(g, check) {
  const body = lines(g, check);
  const n = g.items.length + g.doors.length;
  const head = `Ergon · ${check.title}\nTeam: ${g.team.name} · ${n} item${n === 1 ? "" : "s"}`;
  if (!body.length) return `${head}\n✓ Nothing for your team this week.`;
  const crit = g.items.filter((x) => x.critical).length;
  return [head, crit ? `${crit} critical (🔴)` : "", "", ...body, "", `Full report: ${path.basename(check.report)}`].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n");
}

// ---------- Telegram (δες ../telegram.js) ----------
export { sendTelegram, telegramChats };

// ---------- Email (SMTP) ----------
function smtpSession(sock) {
  let buf = "";
  const waiters = [], ready = [];
  let failure = null;
  sock.setEncoding("utf8");
  sock.on("data", (d) => {
    buf += d;
    // Μια απάντηση τελειώνει σε γραμμή «NNN κείμενο» (με κενό μετά τον κωδικό)
    for (;;) {
      const m = buf.match(/^(?:\d{3}-[^\r\n]*\r?\n)*(\d{3}) [^\r\n]*\r?\n/);
      if (!m) break;
      buf = buf.slice(m[0].length);
      const r = { code: +m[1], text: m[0].trim() };
      const w = waiters.shift();
      if (w) w.resolve(r); else ready.push(r);   // the server may reply before we wait (e.g. the greeting)
    }
  });
  sock.on("error", (e) => { failure = e; while (waiters.length) waiters.shift().reject(e); });
  const read = () => new Promise((resolve, reject) => {
    if (ready.length) return resolve(ready.shift());
    if (failure) return reject(failure);
    waiters.push({ resolve, reject });
  });
  const cmd = async (line, expect) => {
    if (line != null) sock.write(line + "\r\n");
    const r = await read();
    if (expect && !expect.includes(r.code)) throw new Error(`SMTP: "${line ? line.split(" ")[0] : "connect"}" → ${r.text}`);
    return r;
  };
  return { cmd };
}
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
export async function sendEmail(to, subject, text, file) {
  const host = process.env.SMTP_HOST || "smtp.gmail.com";
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS;
  if (!user || !pass) throw new Error("SMTP_USER / SMTP_PASS are missing from .env");
  const from = process.env.MAIL_FROM || user;
  const recipients = [].concat(to).map(String).filter(Boolean);
  const sock = await new Promise((resolve, reject) => {
    const s = port === 465
      ? tls.connect({ host, port, servername: host }, () => resolve(s))
      : net.connect({ host, port }, () => resolve(s));
    s.once("error", reject);
    s.setTimeout(30000, () => s.destroy(new Error("SMTP: the server did not answer")));
  });
  try {
    const { cmd } = smtpSession(sock);
    await cmd(null, [220]);
    await cmd("EHLO ergon.local", [250]);
    await cmd("AUTH LOGIN", [334]);
    await cmd(b64(user), [334]);
    await cmd(b64(pass), [235]);
    await cmd(`MAIL FROM:<${from}>`, [250]);
    for (const r of recipients) await cmd(`RCPT TO:<${r}>`, [250, 251]);
    await cmd("DATA", [354]);
    const boundary = "ergon-" + Date.now().toString(36);
    const parts = [
      `From: Ergon <${from}>`, `To: ${recipients.join(", ")}`, `Subject: ${encHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
      `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
      b64(text).replace(/.{76}/g, "$&\r\n"),
    ];
    if (file && fs.existsSync(file)) {
      parts.push(`--${boundary}`,
        `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${path.basename(file)}"`,
        "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${path.basename(file)}"`, "",
        fs.readFileSync(file).toString("base64").replace(/.{76}/g, "$&\r\n"));
    }
    parts.push(`--${boundary}--`, "");
    const data = parts.join("\r\n").replace(/^\./gm, "..");
    await cmd(data + "\r\n.", [250]);
    await cmd("QUIT", [221]).catch(() => {});
  } finally {
    sock.end();
  }
}

// ---------- Άλλοι agents (A2A) ----------
// Ο agent μιας ομάδας ή ο κεντρικός agent της εταιρείας παίρνει το ίδιο μήνυμα με τους ανθρώπους (κείμενο)
// ΚΑΙ τα ευρήματα ως δομημένα δεδομένα, ώστε να τα επεξεργαστεί. Πρωτόκολλο A2A (Agent2Agent),
// JSON-RPC 2.0, μέθοδος message/send, μορφή v0.3 (μέρη "text" και "data").
// teams.json: "agent": "https://…"  ή  "agent": { "url": "https://…", "tokenEnv": "FIRE_AGENT_TOKEN" }
export async function sendAgent(agent, text, data) {
  const cfg = typeof agent === "string" ? { url: agent } : agent || {};
  if (!cfg.url) throw new Error("The agent url is missing");
  const token = cfg.tokenEnv ? process.env[cfg.tokenEnv] : process.env.AGENT_TOKEN;
  const id = "ergon-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({
      jsonrpc: "2.0", id, method: "message/send",
      params: {
        message: {
          kind: "message", role: "user", messageId: id,
          parts: [
            { kind: "text", text },
            { kind: "data", data },
          ],
          metadata: { from: "ergon", type: "schedule-check" },
        },
      },
    }),
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`Agent ${cfg.url}: ${body.error?.message || res.status}`);
  return body.result;
}

// ---------- Ο τελευταίος έλεγχος (γράφεται από το weekly_door_check / compare_door_schedules) ----------
export function saveLastCheck(check) {
  fs.mkdirSync(path.dirname(LAST_CHECK), { recursive: true });
  fs.writeFileSync(LAST_CHECK, JSON.stringify(check, null, 2));
}
export function readLastCheck() {
  if (!fs.existsSync(LAST_CHECK)) throw new Error("There is no check to send. Run weekly_door_check or compare_door_schedules first.");
  return JSON.parse(fs.readFileSync(LAST_CHECK, "utf8"));
}

// ---------- Αποστολή σε όλες τις ομάδες ----------
export async function notifyTeams({ send = false } = {}) {
  const check = readLastCheck();
  const teams = readTeams();
  const groups = groupByTeam(check, teams);
  const report = [];
  const messages = {};
  for (const g of groups) {
    const text = buildMessage(g, check);
    const count = g.items.length + g.doors.length;
    const channels = [];
    if (g.team.telegram) channels.push("telegram");
    if (g.team.email) channels.push("email");
    if (g.team.agent) channels.push("agent");
    const entry = { team: g.team.name, items: count, critical: g.items.filter((x) => x.critical).length, channels, sent: [], errors: [] };
    if (send && (count > 0 || g.team.sendEmpty)) {
      messages[g.team.name] = text;
      if (g.team.telegram) {
        try { await sendTelegram(g.team.telegram, text, g.team.attach === false ? null : check.report); entry.sent.push("telegram"); }
        catch (e) { entry.errors.push(e.message); }
      }
      if (g.team.agent) {
        const data = {
          check: check.title, date: check.date, team: g.team.name, report: path.basename(check.report || ""),
          findings: g.items.map((x) => ({ door: x.door, parameter: x.param, category: x.category, was: x.was, now: x.now, expected: x.requested, because: x.because, critical: !!x.critical, lifeSafety: LIFE.test(x.param) })),
          doors: g.doors,
        };
        try { await sendAgent(g.team.agent, text, data); entry.sent.push("agent"); }
        catch (e) { entry.errors.push(e.message); }
      }
      if (g.team.email) {
        try { await sendEmail(g.team.email, `Ergon · ${check.title} · ${g.team.name}: ${count} item(s)`, text, g.team.attach === false ? null : check.report); entry.sent.push("email"); }
        catch (e) { entry.errors.push(e.message); }
      }
    }
    if (!send) entry.preview = text.split("\n").slice(0, 8).join("\n");
    report.push(entry);
  }
  if (send && check.archiveDir) logNotifications(check.archiveDir, report, messages);
  return report;
}
