// run-due.js — Τρέχει όσες προγραμματισμένες δουλειές έχει έρθει η ώρα τους, και τελειώνει.
// Το καλεί αυτόματα το macOS (δες «npm run schedule:install»), ή μπορείς να το τρέξεις με: npm run due
//
// Αν ο υπολογιστής ήταν κλειστός την ώρα του προγράμματος, η δουλειά τρέχει την πρώτη φορά
// που θα κληθεί αυτό το αρχείο μετά.

import { runDueJobs } from "./scheduler.js";

const stamp = () => new Date().toLocaleString("el-GR", { timeZone: "Europe/Athens" });
console.log(`[${stamp()}] Checking scheduled jobs`);
try {
  await runDueJobs((msg) => console.log(`[${stamp()}] ${msg}`));
} catch (err) {
  console.error(`[${stamp()}] ❌ ${err.message}`);
  process.exitCode = 1;
}
