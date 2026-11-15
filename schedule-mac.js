// schedule-mac.js — Ενεργοποιεί (ή απενεργοποιεί) τις προγραμματισμένες δουλειές στο macOS.
//
//   npm run schedule:install    → το macOS ελέγχει κάθε 15 λεπτά αν κάποια δουλειά «χρωστάει» εκτέλεση
//   npm run schedule:uninstall  → σταματάει
//
// Χρησιμοποιεί το launchd, τον μηχανισμό του ίδιου του macOS: δουλεύει ακόμα κι αν δεν τρέχει ο server,
// και αν ο Mac κοιμόταν, ο έλεγχος γίνεται μόλις ξυπνήσει.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const LABEL = "com.ergon.scheduler";
const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const project = process.cwd();

function launchctl(...args) {
  try {
    execFileSync("launchctl", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (process.platform !== "darwin") {
  console.log("This tool is for macOS only. On Linux use cron (see the README).");
  process.exit(1);
}

if (process.argv.includes("--uninstall")) {
  launchctl("unload", "-w", plistPath);
  await fs.rm(plistPath, { force: true });
  console.log("✅ Scheduled jobs turned off.");
  process.exit(0);
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${esc(process.execPath)}</string>
    <string>--env-file=.env</string>
    <string>run-due.js</string>
  </array>
  <key>WorkingDirectory</key><string>${esc(project)}</string>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${esc(path.join(project, "memory", "scheduler.log"))}</string>
  <key>StandardErrorPath</key><string>${esc(path.join(project, "memory", "scheduler.log"))}</string>
</dict>
</plist>
`;

await fs.mkdir(path.dirname(plistPath), { recursive: true });
await fs.mkdir(path.join(project, "memory"), { recursive: true });
launchctl("unload", plistPath);
await fs.writeFile(plistPath, plist, "utf8");
if (!launchctl("load", "-w", plistPath)) {
  console.log(`⚠️ The file was written (${plistPath}), but launchctl did not load it. Try: launchctl load -w "${plistPath}"`);
  process.exit(1);
}
console.log("✅ Scheduled jobs turned on.");
console.log("   macOS will check every 15 minutes whether a job is due.");
console.log(`   Log: ${path.join("memory", "scheduler.log")}`);
console.log("   If you move the project folder, run again: npm run schedule:install");
