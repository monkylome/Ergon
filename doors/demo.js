// doors/demo.js: εντολές για το live demo και τις πρόβες.
//
//   npm run demo:reset      → φρέσκα δεδομένα στο input (W45, W46, Target), καθαρό output.
//                             Η μνήμη, οι δουλειές, τα playbooks και οι κανόνες ΜΕΝΟΥΝ.
//   npm run demo:reset -- --all → και επιπλέον σβήνει δουλειές, μνήμη και κανόνες (αρχή από το μηδέν)
//   npm run demo:new-week   → «έρχεται» το BIM της επόμενης εβδομάδας (W47): μπαίνει στο input,
//                             το W45 φεύγει. Μετά το Start, το Ergon βλέπει νέα δεδομένα και τρέχει.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
process.chdir(ROOT);
const [cmd, flag] = process.argv.slice(2);
const IN = path.join(ROOT, "input"), OUT = path.join(ROOT, "output"), DEMO = path.join(HERE, "demo");

if (cmd === "reset") {
  fs.rmSync(IN, { recursive: true, force: true });
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.rmSync(path.join(DEMO, "archive"), { recursive: true, force: true });
  if (flag === "--all") {
    for (const d of ["jobs", "memory", "reports"]) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
    console.log("🧹 Deleted jobs, memory, playbooks, project rules and the reports archive.");
  }
  execFileSync(process.execPath, [path.join(HERE, "gen-demo.js"), "input", "5000"], { stdio: "inherit" });
  console.log("✅ The demo is ready: input = W45, W46, Target · output empty.");
  console.log("   Next: press the gear on the page (first run), and on stage: npm run demo:new-week");
} else if (cmd === "new-week") {
  const w47 = path.join(DEMO, "BIM_Doors_W47.xlsx");
  if (!fs.existsSync(w47)) { console.log("W47 is missing. Run first: npm run demo:reset"); process.exit(1); }
  fs.mkdirSync(path.join(DEMO, "archive"), { recursive: true });
  const old = path.join(IN, "BIM_Doors_W45.xlsx");
  if (fs.existsSync(old)) fs.renameSync(old, path.join(DEMO, "archive", "BIM_Doors_W45.xlsx"));
  fs.copyFileSync(w47, path.join(IN, "BIM_Doors_W47.xlsx"));
  console.log("📥 New BIM export in input: BIM_Doors_W47.xlsx (W45 archived).");
  console.log("   Now in input: " + fs.readdirSync(IN).join(", "));
} else {
  console.log("Usage: npm run demo:reset [-- --all] | npm run demo:new-week");
}
