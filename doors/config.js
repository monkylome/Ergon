// doors/config.js: ρυθμίσεις της σύγκρισης που «μαθαίνει» το Ergon και κρατάει ανάμεσα στις εκτελέσεις.
//
//   memory/schedule-columns.json
//   {
//     "columnMap": { "CLEAROPENING (FROMFFL) WIDTH": "DOOR WIDTH (mm)" },   // στήλη αρχείου ↔ στήλη άλλου αρχείου
//     "ignoreColumns": ["Hardware Set"],                                      // στήλες που δεν συγκρίνονται
//     "keyColumn": "DOOR TAG"                                                 // προαιρετικά: η στήλη-κλειδί
//   }
//
// Είναι απλό κείμενο: το διαβάζεις, το διορθώνεις ή το σβήνεις. Ο φάκελος memory δεν ανεβαίνει στο GitHub.
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("memory", "schedule-columns.json");

export function readColumnConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { columnMap: c.columnMap || {}, ignoreColumns: c.ignoreColumns || [], keyColumn: c.keyColumn || null };
  } catch {
    return { columnMap: {}, ignoreColumns: [], keyColumn: null };
  }
}

export function updateColumnConfig({ pairs = [], ignore = [], unignore = [], keyColumn } = {}) {
  const c = readColumnConfig();
  for (const p of pairs) if (p && p.a && p.b) c.columnMap[String(p.a)] = String(p.b);
  for (const x of ignore) if (x && !c.ignoreColumns.includes(String(x))) c.ignoreColumns.push(String(x));
  c.ignoreColumns = c.ignoreColumns.filter((x) => !unignore.map(String).includes(x));
  if (keyColumn) c.keyColumn = String(keyColumn);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  if (fs.existsSync(FILE)) fs.copyFileSync(FILE, FILE.replace(/\.json$/, ".prev.json")); // the previous version, so you can go back
  fs.writeFileSync(FILE, JSON.stringify(c, null, 2));
  return c;
}
