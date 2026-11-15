// memory.js — Η μνήμη και η εμπειρία του Ergon.
//
// Δύο επίπεδα, όλα σε απλά αρχεία που μπορείς να διαβάσεις, να διορθώσεις ή να σβήσεις:
//
//   memory/memory.md      → γενική μνήμη: ποιος είσαι και τι προτιμάς (για ΟΛΕΣ τις δουλειές)
//   memory/runs.jsonl     → ημερολόγιο: κάθε εκτέλεση σε μία γραμμή
//
//   jobs/<id>/job.json     → μια επαναλαμβανόμενη δουλειά (όνομα και στόχος)
//   jobs/<id>/playbook.md  → πώς γίνεται ΑΥΤΗ η δουλειά: το γράφει και το βελτιώνει το Ergon
//   jobs/<id>/rules.md     → κανόνες από τα σχόλιά σου: έχουν προτεραιότητα, το Ergon δεν τους αλλάζει
//   jobs/<id>/answers.json → οι απαντήσεις σου στις ερωτήσεις, για να μη σε ξαναρωτάει
//   jobs/<id>/history/     → παλιές εκδόσεις του playbook, για να γυρίσεις πίσω αν χρειαστεί

import fs from "node:fs/promises";
import path from "node:path";

const MEMORY_DIR = path.resolve("memory");
const JOBS_DIR = path.resolve("jobs");
const MEMORY_FILE = path.join(MEMORY_DIR, "memory.md");
const RUNS_FILE = path.join(MEMORY_DIR, "runs.jsonl");

// Πόσο κείμενο μνήμης φορτώνουμε σε κάθε στόχο (για να μη χτυπάμε τα όρια tokens).
const MEMORY_CHARS = 3000;
const PLAYBOOK_CHARS = 5000;

export const PLAYBOOK_TEMPLATE = `# Playbook

## Steps that work
(empty: filled in after the first run)

## Data: where it is and how it is organised

## Output format

## Pitfalls

## Checks before finishing
`;

// ---------- Βοηθητικά ----------
async function readText(file, fallback = "") {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return fallback;
  }
}

async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

function today() {
  return new Date().toLocaleDateString("el-GR", { timeZone: "Europe/Athens" });
}

function jobDir(id) {
  // Μόνο απλά ονόματα, για να μη γράψει ποτέ έξω από τον φάκελο jobs.
  if (!/^[a-z0-9-]+$/.test(String(id || ""))) throw new Error("Invalid job");
  return path.join(JOBS_DIR, id);
}

// ---------- Γενική μνήμη ----------
export async function readMemory() {
  return readText(MEMORY_FILE);
}

export async function remember(note) {
  const text = String(note || "").trim().replace(/\s+/g, " ");
  if (!text) return "Empty note, not saved.";
  await fs.mkdir(MEMORY_DIR, { recursive: true });
  const current = await readMemory();
  if (current.includes(text)) return "I already remember that.";
  const header = current ? "" : "# Ergon memory\n\n";
  await fs.appendFile(MEMORY_FILE, `${header}- ${text} (${today()})\n`, "utf8");
  return "Saved to memory.";
}

export async function clearMemory() {
  await fs.rm(MEMORY_FILE, { force: true });
}

// ---------- Ημερολόγιο εκτελέσεων ----------
export async function logRun(entry) {
  await fs.mkdir(MEMORY_DIR, { recursive: true });
  await fs.appendFile(RUNS_FILE, JSON.stringify({ date: new Date().toISOString(), ...entry }) + "\n", "utf8");
}

// includeNotes: να συμπεριληφθούν και τα σημειώματα «δεν έτρεξε / δεν υπήρχαν νέα δεδομένα».
export async function recentRuns(jobId, n = 3, includeNotes = false) {
  const lines = (await readText(RUNS_FILE)).trim().split("\n").filter(Boolean);
  const runs = [];
  for (const line of lines) {
    try {
      const r = JSON.parse(line);
      if (r.kind === "feedback") continue;
      if (!includeNotes && (r.kind === "skipped" || r.kind === "blocked")) continue;
      if (!jobId || r.jobId === jobId) runs.push(r);
    } catch {}
  }
  return runs.slice(-n);
}

// ---------- Δουλειές (jobs) και playbooks ----------
export async function listJobs() {
  let names = [];
  try {
    names = await fs.readdir(JOBS_DIR);
  } catch {
    return [];
  }
  const jobs = [];
  for (const id of names) {
    const job = await readJSON(path.join(JOBS_DIR, id, "job.json"), null);
    if (job) jobs.push(job);
  }
  return jobs.sort((a, b) => a.created.localeCompare(b.created));
}

export async function getJob(id) {
  return readJSON(path.join(jobDir(id), "job.json"), null);
}

export async function createJob(name, goal) {
  const id = "job-" + Date.now().toString(36);
  const dir = jobDir(id);
  await fs.mkdir(path.join(dir, "history"), { recursive: true });
  const job = { id, name: String(name || "New job").slice(0, 80), goal: String(goal || ""), created: new Date().toISOString() };
  await fs.writeFile(path.join(dir, "job.json"), JSON.stringify(job, null, 2), "utf8");
  await fs.writeFile(path.join(dir, "playbook.md"), PLAYBOOK_TEMPLATE, "utf8");
  await fs.writeFile(path.join(dir, "rules.md"), "", "utf8");
  return job;
}

export async function updateJobGoal(id, goal) {
  const job = await getJob(id);
  if (!job || !goal || job.goal === goal) return;
  job.goal = goal;
  await fs.writeFile(path.join(jobDir(id), "job.json"), JSON.stringify(job, null, 2), "utf8");
}

export async function readPlaybook(id) {
  return readText(path.join(jobDir(id), "playbook.md"), PLAYBOOK_TEMPLATE);
}

export async function writePlaybook(id, content) {
  const text = String(content || "").trim();
  if (text.length < 20) return "The playbook is almost empty; not saved.";
  const dir = jobDir(id);
  // Κρατάμε την παλιά έκδοση στο ιστορικό πριν γράψουμε τη νέα.
  const old = await readPlaybook(id);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await fs.mkdir(path.join(dir, "history"), { recursive: true });
  await fs.writeFile(path.join(dir, "history", `playbook-${stamp}.md`), old, "utf8");
  await fs.writeFile(path.join(dir, "playbook.md"), text.slice(0, PLAYBOOK_CHARS) + "\n", "utf8");
  return "Playbook updated (the previous version was kept in the history).";
}

export async function resetPlaybook(id) {
  return writePlaybook(id, PLAYBOOK_TEMPLATE);
}

export async function readRules(id) {
  return readText(path.join(jobDir(id), "rules.md"));
}

export async function addRule(id, rule) {
  const text = String(rule || "").trim().replace(/\s+/g, " ");
  if (!text) return;
  await fs.appendFile(path.join(jobDir(id), "rules.md"), `- ${text} (${today()})\n`, "utf8");
}

export async function readAnswers(id) {
  return readJSON(path.join(jobDir(id), "answers.json"), {});
}

export async function saveAnswers(id, answers) {
  const current = await readAnswers(id);
  for (const a of answers) if (a.byUser) current[a.question] = a.answer;
  await fs.writeFile(path.join(jobDir(id), "answers.json"), JSON.stringify(current, null, 2), "utf8");
}

// ---------- Ό,τι διαβάζει το Ergon στην αρχή κάθε στόχου ----------
export async function buildContext(jobId) {
  const parts = [];

  const memory = (await readMemory()).trim();
  if (memory) {
    parts.push(`MEMORY (the user's general preferences, for all jobs):\n${memory.slice(-MEMORY_CHARS)}`);
  }

  if (jobId) {
    const job = await getJob(jobId);
    if (job) {
      parts.push(`CURRENT JOB: "${job.name}". It is a recurring job: the data changes, the procedure stays the same.`);
      const rules = (await readRules(jobId)).trim();
      if (rules) parts.push(`RULES FROM THE USER (PRIORITY: they override the playbook and your own choices):\n${rules}`);
      parts.push(`PLAYBOOK FOR THIS JOB (your experience from previous runs):\n${await readPlaybook(jobId)}`);
      const answers = await readAnswers(jobId);
      const lines = Object.entries(answers).map(([q, a]) => `- ${q} → ${a}`);
      if (lines.length) parts.push(`THE USER'S ANSWERS FROM PREVIOUS RUNS (do not ask them again):\n${lines.join("\n")}`);
      const runs = await recentRuns(jobId, 3);
      if (runs.length) {
        parts.push(`PREVIOUS RUNS:\n${runs.map((r) => `- ${r.date.slice(0, 10)}: ${r.summary}${r.rating ? ` (rating: ${r.rating})` : ""}`).join("\n")}`);
      }
    }
  }

  return parts.join("\n\n");
}
