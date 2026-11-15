// server.js — Ένας μικρός web server για το demo.
// Ανοίγεις http://localhost:3000, γράφεις στόχο και βλέπεις live τα βήματα του Ergon.
//
// Χρησιμοποιεί "Server-Sent Events": ο server στέλνει μηνύματα στη σελίδα
// καθώς δουλεύει το agent, χωρίς να περιμένει να τελειώσει.
// Όταν το Ergon κάνει ερωτήσεις, η σελίδα στέλνει τις απαντήσεις πίσω στο /answer.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runAgent } from "./agent.js";
import { mdToHtml } from "./mdview.js";
import { listProviders } from "./llm.js";
import * as memory from "./memory.js";
import { runJob, runDueJobs, jobStatus, setSchedule } from "./scheduler.js";
import { listArchive, projectDir } from "./doors/archive.js";

if (process.argv.includes("--mock")) process.env.PROVIDER = "mock";
const PORT = process.env.PORT || 3000;
const ANSWER_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes; then it continues with its own recommendations

// Ερωτήσεις που περιμένουν απάντηση: runId → συνάρτηση που ξεμπλοκάρει το agent.
const pending = new Map();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(await fs.readFile("public/index.html"));
    return;
  }

  // Ποιοι «εγκέφαλοι» είναι διαθέσιμοι, για τις επιλογές στη σελίδα.
  // Τα αρχεία που βλέπει (input) και που έφτιαξε (output) το Ergon, για το πλαίσιο «Files» της σελίδας.
  if (url.pathname === "/files") {
    const list = async (dir) => {
      try {
        const names = (await fs.readdir(path.resolve(dir))).filter((n) => !n.startsWith(".") && n !== "last_check.json");
        const out = [];
        for (const n of names) {
          const st = await fs.stat(path.resolve(dir, n));
          if (st.isFile()) out.push({ name: n, size: st.size, mtime: st.mtimeMs });
        }
        return out.sort((a, b) => b.mtime - a.mtime);
      } catch { return []; }
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ input: await list("input"), output: await list("output") }));
    return;
  }

  // Reports archive: every weekly check of the project (doors/archive.js)
  if (url.pathname === "/reports") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(listArchive()));
    return;
  }
  if (url.pathname === "/reports/file") {
    const week = path.basename(url.searchParams.get("week") || "");
    const name = path.basename(url.searchParams.get("name") || "");
    const types = { ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".csv": "text/csv; charset=utf-8", ".md": "text/plain; charset=utf-8", ".json": "application/json" };
    const type = types[path.extname(name).toLowerCase()];
    try {
      if (!type || !week) throw new Error("bad");
      const data = await fs.readFile(path.join(projectDir(), week, name));
      if (path.extname(name).toLowerCase() === ".md") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(mdToHtml(data.toString("utf8"), `${name.replace(/\.md$/, "")} · ${week}`));
      }
      res.writeHead(200, { "content-type": type, ...(![".md", ".json"].includes(path.extname(name)) && { "content-disposition": `attachment; filename="${name}"` }) });
      res.end(data);
    } catch { res.writeHead(404); res.end("Not found"); }
    return;
  }

  if (url.pathname === "/providers") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ default: process.env.PROVIDER || "groq", providers: await listProviders() }));
    return;
  }

  if (url.pathname === "/run") {
    const goal = url.searchParams.get("goal") || "";
    const provider = url.searchParams.get("provider") || process.env.PROVIDER || "groq";
    const jobId = url.searchParams.get("job") || undefined;
    const runId = randomUUID();
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    send({ type: "run", runId, provider });

    // Περιμένει την απάντηση από τη σελίδα, ή null αν περάσουν τα 5 λεπτά.
    const ask = () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(runId);
          resolve(null);
        }, ANSWER_TIMEOUT_MS);
        pending.set(runId, (answers) => {
          clearTimeout(timer);
          pending.delete(runId);
          resolve(answers);
        });
      });

    // Αν ο χρήστης κλείσει τη σελίδα, δεν περιμένουμε άλλο.
    res.on("close", () => pending.get(runId)?.(null));

    try {
      if (jobId) {
        // Δουλειά: ελέγχουμε προϋποθέσεις και νέα δεδομένα πριν ξυπνήσουμε το μοντέλο.
        await memory.updateJobGoal(jobId, goal);
        const force = url.searchParams.get("force") === "1";
        const result = await runJob(jobId, { onEvent: send, ask, provider, force, trigger: "manual" });
        if (result.status === "skipped") send({ type: "no_new_data", text: result.text });
        if (result.status === "blocked" || result.status === "busy") send({ type: "error", text: result.text });
      } else {
        await runAgent(goal, send, { ask, provider });
      }
    } catch (err) {
      send({ type: "error", text: err.message });
    }
    res.end();
    return;
  }

  // ---------- Δουλειές, μνήμη και σχόλια ----------
  try {
    if (url.pathname === "/jobs" && req.method === "GET") {
      return json(res, 200, await memory.listJobs());
    }
    if (url.pathname === "/jobs" && req.method === "POST") {
      const { name, goal } = await readBody(req);
      if (!String(name || "").trim() || !String(goal || "").trim()) return json(res, 400, { error: "A name and a goal are needed." });
      return json(res, 200, await memory.createJob(name.trim(), goal.trim()));
    }
    if (url.pathname === "/jobs/status" && req.method === "GET") {
      return json(res, 200, await jobStatus(url.searchParams.get("job")));
    }
    if (url.pathname === "/jobs/schedule" && req.method === "POST") {
      const { jobId, schedule } = await readBody(req);
      return json(res, 200, await setSchedule(jobId, schedule));
    }
    if (url.pathname === "/memory" && req.method === "GET") {
      const jobId = url.searchParams.get("job");
      const out = { memory: await memory.readMemory() };
      if (jobId) {
        out.playbook = await memory.readPlaybook(jobId);
        out.rules = await memory.readRules(jobId);
        out.answers = await memory.readAnswers(jobId);
      }
      return json(res, 200, out);
    }
    if (url.pathname === "/memory/clear" && req.method === "POST") {
      const { jobId } = await readBody(req);
      if (jobId) await memory.resetPlaybook(jobId);
      else await memory.clearMemory();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/feedback" && req.method === "POST") {
      const { jobId, rating, comment } = await readBody(req);
      const text = String(comment || "").trim();
      // Σε δουλειά, το σχόλιο γίνεται κανόνας με προτεραιότητα· αλλιώς γενική προτίμηση στη μνήμη.
      if (text && jobId) await memory.addRule(jobId, text);
      if (text && !jobId) await memory.remember(`User feedback: ${text}`);
      await memory.logRun({ kind: "feedback", jobId: jobId || null, rating: rating || null, comment: text });
      return json(res, 200, { ok: true });
    }
  } catch (err) {
    return json(res, 400, { error: err.message });
  }

  // Κατέβασμα αρχείων από τον φάκελο output (μόνο από εκεί, μόνο με όνομα αρχείου).
  if (url.pathname.startsWith("/output/") && req.method === "GET") {
    const name = path.basename(decodeURIComponent(url.pathname.slice("/output/".length)));
    const file = path.resolve("output", name);
    const types = { ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".csv": "text/csv; charset=utf-8", ".md": "text/plain; charset=utf-8" };
    const type = types[path.extname(name).toLowerCase()];
    try {
      if (!type) throw new Error("type");
      const data = await fs.readFile(file);
      res.writeHead(200, { "content-type": type, ...(path.extname(name) !== ".md" && { "content-disposition": `attachment; filename="${name}"` }) });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
    return;
  }

  if (url.pathname === "/answer" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    try {
      const { runId, answers } = JSON.parse(body);
      const resolve = pending.get(runId);
      if (!resolve) {
        res.writeHead(410, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "The question expired or was already answered." }));
        return;
      }
      resolve(Array.isArray(answers) ? answers : null);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(400);
      res.end("Bad request");
    }
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  try {
    return JSON.parse(body || "{}");
  } catch {
    return {};
  }
}

// Όσο τρέχει ο server, ελέγχει κάθε λεπτό αν κάποια προγραμματισμένη δουλειά πρέπει να τρέξει.
// (Για έλεγχο ακόμα κι όταν ο server είναι κλειστός: npm run schedule:install)
if (process.env.SCHEDULER !== "off") {
  const tick = () => runDueJobs((msg) => console.log(msg)).catch((err) => console.error("⏰", err.message));
  setTimeout(tick, 5000);
  setInterval(tick, 60 * 1000);
}

server.listen(PORT, () => {
  console.log(`🚀 Open http://localhost:${PORT}  (PROVIDER=${process.env.PROVIDER || "groq"})`);
});
