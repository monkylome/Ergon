// doors/cli.js: η σύγκριση πορτών χωρίς μοντέλο, κατευθείαν από το terminal (για δοκιμές).
//
//   npm run doors -- compare <παλιό> <νέο>
//   npm run doors -- weekly <BIM προηγ. εβδομάδας> <BIM αυτής> <target>
//
// Τα αρχεία διαβάζονται από το input, τα αποτελέσματα γράφονται στο output.
import { doorTools } from "./tools.js";

const [mode, ...files] = process.argv.slice(2);
const t0 = Date.now();
try {
  if (mode === "compare" && files.length >= 2) {
    console.log(await doorTools[0].run({ old_file: files[0], new_file: files[1] }));
  } else if (mode === "weekly" && files.length >= 3) {
    console.log(await doorTools[1].run({ last_week_bim: files[0], this_week_bim: files[1], target: files[2] }));
  } else {
    console.log("Usage:\n  npm run doors -- compare <old> <new>\n  npm run doors -- weekly <last week BIM> <this week BIM> <target>");
    process.exit(1);
  }
  console.log(`\n⏱  ${Date.now() - t0} ms`);
} catch (err) {
  console.error("Error:", err.message);
  process.exit(2);
}
