// cli.js — Τρέχει το Ergon στο terminal.
// Χρήση: npm run cli -- "ο στόχος σου εδώ"
//
// Αν το Ergon κάνει ερωτήσεις, απαντάς γράφοντας τον αριθμό της επιλογής ή δικό σου κείμενο.
// Με σκέτο Enter κρατάς την επιλογή που προτείνει. Αν δεν υπάρχει άνθρωπος στο terminal
// (π.χ. όταν τρέχει με πρόγραμμα), συνεχίζει αυτόματα με τις προτάσεις του.

import readline from "node:readline/promises";
import { runAgent } from "./agent.js";

const goal = process.argv.slice(2).join(" ");
if (!goal) {
  console.log('Usage: npm run cli -- "your goal here"');
  process.exit(1);
}

async function ask(questions) {
  if (!process.stdin.isTTY) return null;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answers = [];
  for (const q of questions) {
    console.log(`\n❓ ${q.question}`);
    q.options.forEach((o, i) => console.log(`   ${i + 1}. ${o}${o === q.recommended ? "  (recommended)" : ""}`));
    const input = (await rl.question("   Answer (Enter = recommended): ")).trim();
    const n = Number(input);
    answers.push(!input ? q.recommended : Number.isInteger(n) && q.options[n - 1] ? q.options[n - 1] : input);
  }
  rl.close();
  console.log("");
  return answers;
}

try {
  await runAgent(goal, (e) => {
    if (e.type === "start") console.log(`\n🎯 Goal: ${e.goal}\n`);
    if (e.type === "thought") console.log(`💭 ${e.text}`);
    if (e.type === "tool_call") console.log(`🔧 ${e.name}(${JSON.stringify(e.args)})`);
    if (e.type === "tool_result") console.log(`   ↳ ${e.result.slice(0, 200)}\n`);
    if (e.type === "answers") e.answers.forEach((a) => console.log(`✔ ${a.question} → ${a.answer}${a.byUser ? "" : " (Ergon's recommendation)"}`));
    if (e.type === "done") console.log(`\n✅ ${e.text}\n`);
  }, { ask });
} catch (err) {
  console.error(`\n❌ ${err.message}\n`);
  process.exit(1);
}
