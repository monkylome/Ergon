// files.js — Ανάγνωση και σύγκριση αρχείων από τον φάκελο input.
//
// Υποστηρίζει: .xlsx (Excel), .csv, .tsv, .txt, .md, .json
// Χωρίς εξωτερικές βιβλιοθήκες: το .xlsx είναι στην ουσία ένα zip με αρχεία XML,
// οπότε το ανοίγουμε με τα εργαλεία που έχει ήδη το Node.js.
//
// Η σύγκριση πινάκων γίνεται ΜΕ ΚΩΔΙΚΑ, όχι από το μοντέλο: ο κώδικας δεν κάνει λάθη στα νούμερα.
// Το μοντέλο παίρνει μόνο τις διαφορές και τις εξηγεί.

import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

export const INPUT_DIR = path.resolve("input");

export function inputPath(filename) {
  return path.join(INPUT_DIR, path.basename(String(filename || "")));
}

export async function listInput() {
  await fs.mkdir(INPUT_DIR, { recursive: true });
  const names = (await fs.readdir(INPUT_DIR)).filter((n) => !n.startsWith("."));
  const out = [];
  for (const name of names) {
    const st = await fs.stat(path.join(INPUT_DIR, name));
    if (st.isFile()) out.push({ name, size: st.size, modified: st.mtime });
  }
  return out;
}

// ---------- Πίνακες: διαβάζει .xlsx / .csv / .tsv σε { sheets: [{ name, rows: [[...]] }] } ----------
export async function readTable(filename) {
  const file = inputPath(filename);
  const ext = path.extname(file).toLowerCase();
  if (ext === ".xlsx" || ext === ".xlsm") return { sheets: readXlsx(await fs.readFile(file)) };
  if (ext === ".csv" || ext === ".tsv" || ext === ".txt") {
    const text = (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "");
    return { sheets: [{ name: path.basename(file), rows: parseCSV(text, ext === ".tsv" ? "\t" : null) }] };
  }
  if (ext === ".xls") throw new Error("Old .xls files are not supported. Save it from Excel as .xlsx or .csv.");
  throw new Error(`The file ${path.basename(file)} is not a table (.xlsx, .csv, .tsv).`);
}

// CSV με εισαγωγικά. Βρίσκει μόνο του αν ο διαχωριστής είναι , ή ; (το ελληνικό Excel βγάζει συχνά ;)
export function parseCSV(text, delimiter) {
  const firstLine = text.split(/\r?\n/)[0] || "";
  const d = delimiter || ((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",");
  const rows = [];
  let row = [], cell = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === d) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

// ---------- Ελάχιστος αναγνώστης .xlsx ----------
function unzip(buf) {
  // Βρίσκουμε τον «κατάλογο» του zip στο τέλος του αρχείου.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("The file is not a valid .xlsx.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    files[name] = () => (method === 0 ? data : zlib.inflateRawSync(data)).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const decode = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
   .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
   .replace(/&amp;/g, "&");

const textOf = (xml) => decode([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));

function colIndex(ref) {
  const letters = ref.replace(/[0-9]/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function readXlsx(buf) {
  const zip = unzip(buf);
  const get = (name) => (zip[name] ? zip[name]() : "");
  const shared = [...get("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const rels = {};
  for (const m of get("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/Id="([^"]+)"/) || [])[1];
    const target = (m[0].match(/Target="([^"]+)"/) || [])[1];
    if (id && target) rels[id] = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
  }
  const sheets = [];
  for (const m of get("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = decode((m[0].match(/name="([^"]*)"/) || [])[1] || "Sheet");
    const rid = (m[0].match(/r:id="([^"]+)"/) || [])[1];
    const xml = get(rels[rid] || "");
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1], inner = c[2] || "";
        const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1];
        const type = (attrs.match(/t="([^"]+)"/) || [])[1];
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let value = "";
        if (type === "s") value = shared[+v] ?? "";
        else if (type === "inlineStr") value = textOf(inner);
        else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
        else if (v !== undefined) value = decode(v);
        const idx = ref ? colIndex(ref) : row.length;
        while (row.length < idx) row.push("");
        row[idx] = value;
      }
      if (row.some((x) => String(x).trim() !== "")) rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

// ---------- Μορφοποίηση για το μοντέλο ----------
export function tableToText(rows, maxRows = 150) {
  const shown = rows.slice(0, maxRows).map((r, i) => `${i + 1}: ${r.map((c) => String(c).replace(/\s+/g, " ").trim()).join(" | ")}`);
  const more = rows.length > maxRows ? `\n…and ${rows.length - maxRows} more rows (${rows.length} in total).` : "";
  return shown.join("\n") + more;
}

// ---------- Σύγκριση δύο πινάκων ----------
// Ταιριάζει τις γραμμές με μια στήλη-κλειδί (π.χ. κωδικός πόρτας). Αν δεν δοθεί, διαλέγει
// την πρώτη στήλη με μοναδικές, μη κενές τιμές.
export function compareTables(oldRows, newRows, keyColumn) {
  const header = newRows[0] || oldRows[0] || [];
  const oldHeader = oldRows[0] || [];
  const norm = (s) => String(s ?? "").trim().toLowerCase();

  let key = -1;
  if (keyColumn !== undefined && keyColumn !== "") {
    key = header.findIndex((h) => norm(h) === norm(keyColumn));
    if (key < 0 && /^\d+$/.test(String(keyColumn))) key = Number(keyColumn) - 1;
    if (key < 0) throw new Error(`Column "${keyColumn}" not found. Columns: ${header.join(", ")}`);
  } else {
    for (let c = 0; c < header.length; c++) {
      const vals = newRows.slice(1).map((r) => norm(r[c]));
      if (vals.length && vals.every((v) => v) && new Set(vals).size === vals.length) { key = c; break; }
    }
    if (key < 0) throw new Error(`No column with unique values was found to match the rows. Give key_column. Columns: ${header.join(", ")}`);
  }

  const index = (rows, hdr) => {
    const k = hdr.findIndex((h) => norm(h) === norm(header[key]));
    const col = k >= 0 ? k : key;
    const map = new Map();
    for (const r of rows.slice(1)) if (norm(r[col])) map.set(norm(r[col]), r);
    return map;
  };
  const oldMap = index(oldRows, oldHeader);
  const newMap = index(newRows, header);

  const added = [], removed = [], changed = [];
  for (const [k, r] of newMap) if (!oldMap.has(k)) added.push(r);
  for (const [k, r] of oldMap) if (!newMap.has(k)) removed.push(r);
  for (const [k, nr] of newMap) {
    const or = oldMap.get(k);
    if (!or) continue;
    const diffs = [];
    header.forEach((h, c) => {
      const oc = oldHeader.findIndex((x) => norm(x) === norm(h));
      if (oc < 0) return; // new column: already listed under "New columns"
      const ov = String(oc >= 0 ? or[oc] ?? "" : "").trim();
      const nv = String(nr[c] ?? "").trim();
      if (ov !== nv) diffs.push({ column: h, old: ov, new: nv });
    });
    if (diffs.length) changed.push({ key: nr[key], diffs });
  }

  const newCols = header.filter((h) => !oldHeader.some((x) => norm(x) === norm(h)));
  const goneCols = oldHeader.filter((h) => !header.some((x) => norm(x) === norm(h)));
  return { keyName: header[key], added, removed, changed, newCols, goneCols, header };
}

export function diffToText(d, limit = 60) {
  const lines = [
    `Key column: ${d.keyName}`,
    `Summary: ${d.added.length} new rows, ${d.removed.length} removed, ${d.changed.length} changed.`,
  ];
  if (d.newCols.length) lines.push(`New columns: ${d.newCols.join(", ")}`);
  if (d.goneCols.length) lines.push(`Removed columns: ${d.goneCols.join(", ")}`);
  let n = 0;
  const cut = () => ++n > limit;
  if (d.added.length) lines.push("\nNEW ROWS:");
  for (const r of d.added) { if (cut()) break; lines.push(`+ ${d.header.map((h, i) => `${h}=${r[i] ?? ""}`).join(" | ")}`); }
  if (d.removed.length) lines.push("\nREMOVED:");
  for (const r of d.removed) { if (cut()) break; lines.push(`- ${r.join(" | ")}`); }
  if (d.changed.length) lines.push("\nCHANGES:");
  for (const c of d.changed) { if (cut()) break; lines.push(`~ ${c.key}: ${c.diffs.map((x) => `${x.column}: «${x.old}» → «${x.new}»`).join("; ")}`); }
  if (n > limit) lines.push(`\n…there are more differences (showing the first ${limit}).`);
  return lines.join("\n");
}
