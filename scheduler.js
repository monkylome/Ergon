// scheduler.js — Προγραμματισμένες δουλειές.
//
// Κάθε δουλειά μπορεί να έχει πρόγραμμα, π.χ. «κάθε Δευτέρα 07:00».
// Όταν έρθει η ώρα (ή όταν πατήσεις Start), το Ergon:
//   1. ελέγχει τις προϋποθέσεις (υπάρχει κλειδί; υπάρχουν αρχεία στο input;)
//   2. ελέγχει αν υπάρχουν ΝΕΑ δεδομένα από την τελευταία φορά (με «αποτύπωμα» του φακέλου input, χωρίς μοντέλο)
//   3. τρέχει μόνο αν υπάρχει κάτι νέο· αλλιώς αφήνει ένα σύντομο σημείωμα ότι έλεγξε.
//
// Αν ο υπολογιστής ήταν κλειστός την ώρα του προγράμματος, η δουλειά τρέχει μόλις ξαναγίνει έλεγχος
// (όταν ανοίξει ο server ή όταν το macOS ξυπνήσει το run-due.js).

import { telegramAsk, sendTelegram, ownerChat } from "./telegram.js";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { runAgent } from "./agent.js";
import { getJob, listJobs, logRun, recentRuns } from "./memory.js";
import { listInput } from "./files.js";
import { listProviders } from "./llm.js";

const JOBS_DIR = path.resolve("jobs");
const OUTPUT_DIR = path.resolve("output");
const LOCK_STALE_MS = 30 * 60 * 1000;
// Σημερινή ημερομηνία ως 2026-11-16 (ώρα Ελλάδας), για ονόματα αρχείων.
const isoDay = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Athens" });
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ---------- Κατάσταση κάθε δουλειάς (jobs/<id>/state.json) ----------
async function readState(id) {
  try {
    return JSON.parse(await fs.readFile(path.join(JOBS_DIR, id, "state.json"), "utf8"));
  } catch {
    return {};
  }
}
async function writeState(id, patch) {
  const state = { ...(await readState(id)), ...patch };
  await fs.writeFile(path.join(JOBS_DIR, id, "state.json"), JSON.stringify(state, null, 2), "utf8");
  return state;
}

// ---------- Πρόγραμμα ----------
// schedule = { days: [1], time: "07:00" }  (0 = Κυριακή … 6 = Σάββατο), ή null για «χωρίς πρόγραμμα»
export async function setSchedule(id, schedule) {
  const job = await getJob(id);
  if (!job) throw new Error("Job not found");
  if (schedule) {
    const days = [...new Set((schedule.days || []).map(Number))].filter((d) => d >= 0 && d <= 6);
    const time = /^\d{2}:\d{2}$/.test(schedule.time || "") ? schedule.time : "07:00";
    if (!days.length) throw new Error("Choose at least one day");
    job.schedule = { days, time };
    // Από τώρα και πέρα: δεν «χρωστάει» εκτελέσεις από το παρελθόν.
    await writeState(id, { lastSlot: lastSlot(job.schedule, new Date())?.toISOString() || null });
  } else {
    job.schedule = null;
  }
  await fs.writeFile(path.join(JOBS_DIR, id, "job.json"), JSON.stringify(job, null, 2), "utf8");
  return job;
}

function slotOn(date, time) {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(date);
  d.setHours(h, m, 0, 0);
  return d;
}

// Η πιο πρόσφατη προγραμματισμένη ώρα που έχει ήδη περάσει.
function lastSlot(schedule, now) {
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now);
    day.setDate(now.getDate() - back);
    if (!schedule.days.includes(day.getDay())) continue;
    const slot = slotOn(day, schedule.time);
    if (slot <= now) return slot;
  }
  return null;
}

export function nextSlot(schedule, now = new Date()) {
  if (!schedule) return null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(now);
    day.setDate(now.getDate() + ahead);
    if (!schedule.days.includes(day.getDay())) continue;
    const slot = slotOn(day, schedule.time);
    if (slot > now) return slot;
  }
  return null;
}

export function describeSchedule(schedule) {
  if (!schedule) return "No schedule";
  return `Every ${schedule.days.map((d) => DAY_NAMES[d]).join(", ")} at ${schedule.time}`;
}

// ---------- Νέα δεδομένα; ----------
// «Αποτύπωμα» του φακέλου input: ονόματα, μεγέθη και ώρες αλλαγής. Αν αλλάξει, υπάρχουν νέα δεδομένα.
async function fingerprint() {
  const files = await listInput();
  const sig = files.map((f) => `${f.name}|${f.size}|${f.modified.getTime()}`).sort().join("\n");
  return { hash: crypto.createHash("sha256").update(sig).digest("hex"), count: files.length };
}

export async function checkJob(id, provider) {
  const job = await getJob(id);
  if (!job) return { ok: false, reason: "Job not found." };
  const state = await readState(id);

  // Προϋποθέσεις
  const p = provider || process.env.PROVIDER || "groq";
  const prov = (await listProviders()).find((x) => x.id === p);
  if (prov && !prov.available) return { ok: false, reason: `The brain "${prov.label}" is not available: ${prov.reason}` };
  const fp = await fingerprint();
  if (job.usesInput !== false && fp.count === 0) {
    return { ok: false, reason: "The input folder is empty. Put the job's files there." };
  }

  const isNew = !state.lastRun || state.inputHash !== fp.hash;
  return { ok: true, isNew, fingerprint: fp.hash, lastRun: state.lastRun || null };
}

// ---------- Εκτέλεση μιας δουλειάς (από τη σελίδα, το πρόγραμμα ή το terminal) ----------
// Επιστρέφει { status: "ran" | "skipped" | "blocked" | "busy", text }
export async function runJob(id, { onEvent = () => {}, ask, provider, force = false, trigger = "manual" } = {}) {
  const job = await getJob(id);
  if (!job) return { status: "blocked", text: "Job not found." };

  const check = await checkJob(id, provider);
  if (!check.ok) {
    await note(job, "blocked", check.reason, trigger);
    return { status: "blocked", text: check.reason };
  }
  if (!check.isNew && !force) {
    const since = check.lastRun ? new Date(check.lastRun).toLocaleString("el-GR", { timeZone: "Europe/Athens" }) : "—";
    const text = `I checked the input folder: no new data since the last run (${since}). The last result still stands.`;
    await note(job, "skipped", text, trigger);
    return { status: "skipped", text, since: check.lastRun };
  }

  // Κλείδωμα: να μην τρέξει η ίδια δουλειά δύο φορές ταυτόχρονα (π.χ. server + macOS).
  const lock = path.join(JOBS_DIR, id, "running.lock");
  try {
    const st = await fs.stat(lock);
    if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return { status: "busy", text: "The job is already running." };
  } catch {}
  await fs.writeFile(lock, String(process.pid));

  try {
    const goal = `${job.goal}\n\n(Today's date: ${new Date().toLocaleDateString("en-GB", { timeZone: "Europe/Athens" })}. ` +
      `If you write a result file, put the date in its name, e.g. ${isoDay()}-report.md.)`;
    const text = await runAgent(goal, onEvent, { ask, provider, jobId: id, trigger });
    await writeState(id, { lastRun: new Date().toISOString(), inputHash: check.fingerprint });
    return { status: "ran", text };
  } finally {
    await fs.rm(lock, { force: true });
  }
}

async function note(job, kind, text, trigger) {
  await logRun({ kind, jobId: job.id, trigger, summary: text });
  // Για τις αυτόματες εκτελέσεις αφήνουμε και σημείωμα στο output, για όποιον ανοίξει τον υπολογιστή.
  if (trigger === "schedule") {
    const day = isoDay();
    const safe = job.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "job";
    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    await fs.writeFile(path.join(OUTPUT_DIR, `${day}-${safe}-${kind === "skipped" ? "no-new-data" : "not-run"}.md`),
      `# ${job.name}\n\n${new Date().toLocaleString("el-GR", { timeZone: "Europe/Athens" })}\n\n${text}\n`, "utf8");
  }
}

// ---------- Ποιες δουλειές «χρωστάνε» εκτέλεση; ----------
export async function runDueJobs(log = console.log) {
  const now = new Date();
  for (const job of await listJobs()) {
    if (!job.schedule) continue;
    const slot = lastSlot(job.schedule, now);
    if (!slot) continue;
    const state = await readState(job.id);
    if (state.lastSlot && new Date(state.lastSlot) >= slot) continue;
    await writeState(job.id, { lastSlot: slot.toISOString() });
    log(`⏰ ${job.name}: scheduled time ${slot.toLocaleString("en-GB")}`);
    // Αν υπάρχει Telegram του υπευθύνου: οι ερωτήσεις πάνε εκεί (με κουμπιά) αντί να χαθούν,
    // και στο τέλος στέλνεται σύντομη αναφορά. Χωρίς Telegram, συνεχίζει με τις προτεινόμενες επιλογές.
    const owner = ownerChat();
    const ask = owner && process.env.TELEGRAM_BOT_TOKEN
      ? (questions) => telegramAsk(questions, { chatId: owner, title: `Ergon · ${job.name}` })
      : undefined;
    const result = await runJob(job.id, { trigger: "schedule", ask }).catch((err) => ({ status: "error", text: err.message }));
    log(`   → ${result.status}: ${String(result.text || "").slice(0, 200)}`);
    if (owner && process.env.TELEGRAM_BOT_TOKEN && result.status !== "skipped") {
      const icon = result.status === "ran" ? "✅" : "⚠️";
      await sendTelegram(owner, `${icon} Ergon · ${job.name} (${result.status})\n\n${String(result.text || "")}`)
        .catch((err) => log(`   Telegram: ${err.message}`));
    }
  }
}

// ---------- Για τη σελίδα: κατάσταση μιας δουλειάς ----------
export async function jobStatus(id) {
  const job = await getJob(id);
  if (!job) return null;
  const state = await readState(id);
  const check = await checkJob(id);
  const notes = (await recentRuns(id, 1, true))[0] || null;
  return {
    schedule: job.schedule || null,
    scheduleText: describeSchedule(job.schedule),
    next: nextSlot(job.schedule)?.toISOString() || null,
    lastRun: state.lastRun || null,
    hasNewData: check.ok ? check.isNew : null,
    blocked: check.ok ? null : check.reason,
    last: notes,
  };
}
