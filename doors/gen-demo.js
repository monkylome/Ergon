// doors/gen-demo.js: ρεαλιστικό ΣΥΝΘΕΤΙΚΟ door schedule για το demo.
// Ίδια δομή στηλών και ίδιοι κανόνες με ένα πραγματικό schedule έργου, αλλά όλες οι πόρτες είναι ψεύτικες.
//
//   npm run doors:demo                      → γράφει 3 αρχεία στο input
//   node doors/gen-demo.js [outDir] [doors]
//
// Αρχεία:
//   BIM_Doors_W45.xlsx   το BIM export της προηγούμενης εβδομάδας
//   BIM_Doors_W46.xlsx   το BIM export αυτής της εβδομάδας (με αλλαγές, λάθη και «θόρυβο» μορφοποίησης)
//   Doors_Target.xlsx    το «σωστό» schedule του υπευθύνου πορτών
// Η «σωστή απάντηση» γράφεται στο doors/ground_truth.json (όχι στο input, για να μην τη δει το agent).
import path from "node:path";
import fs from "node:fs";
import { writeXlsx, indexToCol } from "./xlsx.js";

const outDir = path.resolve(process.argv[2] || "input");
const N = parseInt(process.argv[3] || "5000", 10);
fs.mkdirSync(outDir, { recursive: true });

let seed = 2026;
function rnd() { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;
const weighted = (list) => { let r = rnd() * list.reduce((s, x) => s + x[1], 0); for (const [v, w] of list) if ((r -= w) <= 0) return v; return list[0][0]; };

// Οι επικεφαλίδες είναι σε ΕΝΑ σημείο: αν τα ονόματα του πραγματικού αρχείου διαφέρουν, αλλάζουν μόνο εδώ.
const COL = {
  // The exact column names of the real project's door schedule (same in the BIM export and the manager's file).
  // Text in brackets is a sub-note of the word before it, e.g. FIRE RATING (MIN.) = fire rating in minutes.
  bld: "BUILDING", bldLvl: "building", level: "LEVEL", room: "ROOM CODE", roomName: "ROOM NAME",
  tag: "DOOR TAG", type: "DOOR TYPE", detail: "DOOR TYPE DETAIL DRAWING",
  sw: "STRUCTURAL WIDTH (mm)", sh: "STRUCTURAL HEIGHT (mm)", dw: "DOOR WIDTH (mm)", dh: "DOOR HEIGHT (mm)",
  model: "MODEL", func: "FUNCTION", hand: "HANDING DIN", acoustic: "ACOUSTIC RATING (dB)", fire: "FIRE RATING (MIN.)",
  reqClear: "REQUIRED CLEAR OPENING (mm)", smoke: "SMOKE DOOR", vision: "VISION PANEL",
  frameType: "FRAME TYPE", frameMat: "FRAME MATERIAL", frameFin: "FRAME FINISH",
  leafMat: "LEAF MATERIAL", leafFin: "LEAF FINISH (both front & back)",
  wall: "WALL TYPE", wallTh: "WALL THICKNESS (mm)", ral: "RAL COLOUR",
  kick: "KICKPLATE (Armor Plate up to 90cm height (both sides), extended across the full with of the panel)",
  midrail: "MidRail", sheet: "Sheet Protection (text)", edge: "Edge Protection",
  panic: "Panic Bar", closer: "DOOR CLOSER_txt",
  h1: "HANDLE TYPE (Secure Side)", h2: "HANDLE TYPE (Unsecure Side)", h3: "Handle Type 3", h4: "Handle Type 4",
  priority: "Priority mechanism", flush: "Flush Bolt", dropSeal: "Drop Down Seal", lock: "LOCK with CYLINDER",
  security: "SECURITY", secEl: "Security - Electric Strike", contactTxt: "Door Contact_txt",
  auto: "Automatic Door (text)", hold: "HOLD OPEN (ELM - ELECTROMAGNETIC, MEC - MECHANICAL)", hw: "Hardware Set",
  undercut: "UNDERCUT", detailDrawing: "DETAIL DRAWING", comments: "COMMENTS",
};
const COLUMNS = Object.values(COL);

// ---------- Το (ψεύτικο) έργο ----------
const ZONES_PODIUM = ["A", "B", "E", "F"];
const BUILDINGS = [
  { name: "PODIUM", levels: ["LL2", "LL1", "GF", "L01", "L02"], zones: ZONES_PODIUM, prefix: (lv) => ({ LL2: "C", LL1: "B", GF: "G", L01: "P", L02: "Q" }[lv]) },
  { name: "TOWER", levels: Array.from({ length: 20 }, (_, i) => "L" + String(i + 3).padStart(2, "0")), zones: ["M", "N", "S"], tower: true },
  { name: "CAR PARK", levels: ["P1", "P2", "P3"], zones: ["A", "B"], prefix: () => "CP" },
];
const ROOMS = [
  ["CORRIDOR", 10], ["BOH CORRIDOR", 8], ["OFFICE", 8], ["STORAGE", 6], ["MEP", 5], ["MECH", 4], ["TR", 3], ["DC2", 1],
  ["ELEVATOR LOBBY", 4], ["STAIR", 6], ["MAIN ELECTRICAL ROOM", 3], ["LAUNDRY", 2], ["VESTIBULE", 2], ["SPRINKLER ROOM", 2],
  ["GUEST ROOM", 30], ["BATHROOM", 18], ["CONFERENCE", 3], ["TRAINING", 2], ["VALET PARKING", 2], ["LOCKED STORAGE", 2],
  ["CHEMICAL STORAGE", 1], ["POOL EQUIPMENT ROOM", 1],
];
const FIRE_ROOMS = { "STAIR": "90", "MAIN ELECTRICAL ROOM": "90", "ELEVATOR LOBBY": "60", "BOH CORRIDOR": "60", "MECH": "60", "MEP": "60", "CHEMICAL STORAGE": "60", "SPRINKLER ROOM": "60", "VESTIBULE": "90", "LAUNDRY": "60", "STORAGE": "35", "TR": "35", "DC2": "60", "POOL EQUIPMENT ROOM": "60" };
const WALLS = [["A15.9.3", 180], ["A15.4F.3", 180], ["B15.3F.3", 210], ["B15.1.3", 210], ["M20.F.1", 200], ["M20.F.0", 200], ["A7.4.3", 100], ["B10.3.3", 160], ["B10.10F.3", 155], ["E15.1.3", 210]];

const usedTags = new Set();
const doors = [];
function roomCode(b, lv, zone) {
  if (b.tower) return `${lv.slice(1)}${zone}${1 + Math.floor(rnd() * 60)}`;               // 18M32 → doors 18M32a, 18M32b…
  const p = b.prefix(lv);
  return p.length === 2 ? `${p}${100 + Math.floor(rnd() * 400)}` : `${p}${String.fromCharCode(65 + Math.floor(rnd() * 12))}${String(1 + Math.floor(rnd() * 40)).padStart(2, "0")}`;
}
function makeDoor(b, lv, zone, room, roomName, letter) {
  const tag = room + letter;
  if (usedTags.has(tag)) return null;
  usedTags.add(tag);
  const fire = FIRE_ROOMS[roomName] && chance(0.9) ? FIRE_ROOMS[roomName] : roomName === "CORRIDOR" && chance(0.4) ? "60" : "--";
  const double = ["CORRIDOR", "BOH CORRIDOR", "ELEVATOR LOBBY", "VESTIBULE", "MAIN ELECTRICAL ROOM", "STAIR", "MECH", "VALET PARKING"].includes(roomName) ? chance(0.55) : chance(0.05);
  const sw = double ? pick([2000, 2000, 2380, 2500, 2520]) : pick([1000, 1000, 1000, 1300]);
  const sh = pick([2200, 2200, 2200, 2310, 2440, 2500]);
  const escape = double && fire !== "--" && chance(0.6);
  const guest = roomName === "GUEST ROOM" || roomName === "BATHROOM";
  const [wall, wallTh] = pick(WALLS);
  const secure = ["MAIN ELECTRICAL ROOM", "TR", "DC2", "LOCKED STORAGE", "CHEMICAL STORAGE"].includes(roomName);
  const d = {
    [COL.bld]: b.name, [COL.bldLvl]: `${b.name} ${lv}`, [COL.level]: `${lv}-${zone}`, [COL.room]: room, [COL.roomName]: roomName,
    [COL.tag]: tag, [COL.type]: double ? "B" : "A",
    [COL.detail]: `${double ? "B" : "A"}.${pick(double ? ["01", "01", "03"] : ["01", "01", "01", "03", "04"])}${fire !== "--" ? ".f" : chance(0.05) ? ".a" : ""}`,
    [COL.sw]: sw, [COL.sh]: sh, [COL.dw]: sw - 80, [COL.dh]: sh - 40,
    [COL.model]: double ? "DOUBLE" : "SINGLE", [COL.func]: "Interior", [COL.hand]: pick(["LEFT", "RIGHT"]),
    [COL.acoustic]: guest || roomName === "CONFERENCE" ? pick(["35", "40", "45"]) : "NO",
    [COL.fire]: fire, [COL.reqClear]: escape && chance(0.5) ? String(sw - 120) : "--",
    [COL.smoke]: fire !== "--" && fire !== "35" ? "YES" : "NO", [COL.vision]: roomName === "CORRIDOR" && chance(0.3) ? "YES" : "NO",
    [COL.frameType]: "", [COL.frameMat]: guest ? pick(["HM", "TIMBER"]) : "HM", [COL.frameFin]: "PAINT",
    [COL.leafMat]: guest ? pick(["HM", "TIMBER"]) : "HM", [COL.leafFin]: guest ? pick(["PAINT", "VENEER"]) : "PAINT",
    [COL.wall]: wall, [COL.wallTh]: wallTh, [COL.ral]: "",
    [COL.kick]: ["BOH CORRIDOR", "LAUNDRY", "MECH", "MEP", "STORAGE"].includes(roomName) && chance(0.6) ? "YES" : "NO",
    [COL.midrail]: "NO", [COL.sheet]: "NO", [COL.edge]: "NO",
    [COL.panic]: escape ? "YES" : "NO", [COL.closer]: fire !== "--" || chance(0.2) ? "YES" : "NO",
    [COL.h1]: escape ? "PUSH BAR" : chance(0.03) ? "ADA" : "LEVER",
    [COL.h2]: escape ? "LEVER" : double ? "DUMMY LEVER" : chance(0.15) ? "DUMMY LEVER" : "LEVER",
    [COL.h3]: double ? (escape ? "PUSH BAR" : "DUMMY LEVER") : "N/A", [COL.h4]: double ? "DUMMY LEVER" : "N/A",
    [COL.priority]: double ? pick(["YES", "NO"]) : "N/A", [COL.flush]: double ? "YES" : "N/A",
    [COL.dropSeal]: guest ? "YES" : "NO", [COL.lock]: "YES",
    [COL.security]: secure ? "CR" : "NO", [COL.secEl]: "NO",
    [COL.contactTxt]: secure || fire === "90" ? "YES" : "NO",
    [COL.auto]: roomName === "ELEVATOR LOBBY" && chance(0.3) ? "YES" : "NO",
    [COL.hold]: fire !== "--" && double ? pick(["NO", "MEC", "ELM"]) : "NO",
    [COL.hw]: (fire !== "--" ? "BE" : "B") + String(1 + Math.floor(rnd() * 30)).padStart(2, "0"),
    [COL.undercut]: guest ? 10 : 5,
    [COL.detailDrawing]: `ARC-5805${String(10 + Math.floor(rnd() * 40))}`,
    [COL.comments]: chance(0.06) ? pick(["Check with interior designer", "Coordinate with MEP", "Mock-up approved"]) : "",
  };
  return d;
}
while (doors.length < N) {
  const b = weighted([[BUILDINGS[0], 30], [BUILDINGS[1], 60], [BUILDINGS[2], 10]]);
  const lv = pick(b.levels), zone = pick(b.zones);
  const roomName = b.name === "CAR PARK" ? pick(["CORRIDOR", "STAIR", "MEP", "STORAGE", "VALET PARKING"]) : b.tower ? weighted(ROOMS) : weighted(ROOMS.filter((r) => r[0] !== "GUEST ROOM" && r[0] !== "BATHROOM"));
  const room = roomCode(b, lv, zone);
  const count = roomName.includes("CORRIDOR") || roomName === "VALET PARKING" ? 2 + Math.floor(rnd() * 6) : 1 + Math.floor(rnd() * 2);
  for (let i = 0; i < count && doors.length < N; i++) {
    const d = makeDoor(b, lv, zone, room, roomName, "abcdefgh"[i]);
    if (d) doors.push(d);
  }
}

// ---------- Αιτήματα του υπευθύνου (BIM W45 → target) ----------
const clone = (rows) => rows.map((r) => ({ ...r }));
const byTag = (rows) => Object.fromEntries(rows.map((r) => [r[COL.tag], r]));
const prev = doors;
const target = clone(prev);
const T = byTag(target);
const EDIT = {
  [COL.hw]: () => (chance(0.5) ? "BE" : "B") + String(1 + Math.floor(rnd() * 30)).padStart(2, "0"),
  [COL.h2]: () => pick(["LEVER", "DUMMY LEVER", "ADA"]),
  [COL.kick]: () => pick(["YES", "NO"]),
  [COL.closer]: () => pick(["YES", "NO"]),
  [COL.hand]: () => pick(["LEFT", "RIGHT"]),
  [COL.dropSeal]: () => pick(["YES", "NO"]),
  [COL.leafFin]: () => pick(["PAINT", "VENEER", "HPL"]),
  [COL.acoustic]: () => pick(["35", "40", "45", "NO"]),
  [COL.contactTxt]: () => pick(["YES", "NO"]),
  [COL.hold]: () => pick(["NO", "MEC", "ELM"]),
};
const requests = [], touched = new Set();
const singles = prev.filter((d) => d[COL.model] === "SINGLE");
while (requests.length < 60) {
  const d = pick(singles), col = pick(Object.keys(EDIT)), id = d[COL.tag];
  if (touched.has(id + "|" + col)) continue;
  const to = EDIT[col]();
  if (String(to) === String(T[id][col])) continue;
  touched.add(id + "|" + col);
  requests.push({ id, col, from: T[id][col], to });
  T[id][col] = to;
}
// μία αίτηση για μεγαλύτερο άνοιγμα (αλλάζουν 4 τιμές μαζί, όπως στην πράξη)
{
  const d = singles.find((x) => x[COL.sw] === 1000 && !requests.some((r) => r.id === x[COL.tag]));
  for (const [col, to] of [[COL.sw, 1300], [COL.dw, 1220]]) { requests.push({ id: d[COL.tag], col, from: T[d[COL.tag]][col], to }); T[d[COL.tag]][col] = to; touched.add(d[COL.tag] + "|" + col); }
}
const newDoors = [];
for (const [room, name] of [["14M61", "OFFICE"], ["BP07", "STORAGE"], ["CP512", "MEP"]]) {
  const b = room.startsWith("CP") ? BUILDINGS[2] : room.startsWith("14") ? BUILDINGS[1] : BUILDINGS[0];
  const lv = room.startsWith("14") ? "L14" : room.startsWith("CP") ? "P2" : "LL1";
  const d = makeDoor(b, lv, room.startsWith("14") ? "M" : "B", room, name, "a");
  newDoors.push(d); target.push(d);
}
const removeIds = [pick(singles)[COL.tag], pick(singles)[COL.tag]];
const targetFinal = target.filter((d) => !removeIds.includes(d[COL.tag]));

// ---------- BIM W46: οι modelers εφάρμοσαν τα περισσότερα, όχι όλα, και άλλαξαν και πράγματα κατά λάθος ----------
const curr = clone(prev);
const C = byTag(curr);
const truth = { applied: [], wrongValue: [], pending: [], unexpected: [], addedApplied: [], addedPending: [], removedApplied: [], removedPending: [], unexpectedAdded: [], unexpectedRemoved: [] };
const order = [...requests].sort(() => rnd() - 0.5);
order.forEach((r, i) => {
  if (i < 6) { truth.pending.push(r); return; }
  if (i < 14 && truth.wrongValue.length < 4 && EDIT[r.col]) {
    let wrong; for (let k = 0; k < 10 && (wrong === undefined || [String(r.to), String(r.from)].includes(String(wrong))); k++) wrong = EDIT[r.col]();
    if (![String(r.to), String(r.from)].includes(String(wrong))) { C[r.id][r.col] = wrong; truth.wrongValue.push({ ...r, actual: wrong }); return; }
  }
  C[r.id][r.col] = r.to; truth.applied.push(r);
});
let currFinal = curr;
newDoors.forEach((d, i) => { if (i < 2) { currFinal.push({ ...d }); truth.addedApplied.push(d[COL.tag]); } else truth.addedPending.push(d[COL.tag]); });
currFinal = currFinal.filter((d) => d[COL.tag] !== removeIds[0]);
truth.removedApplied.push(removeIds[0]); truth.removedPending.push(removeIds[1]);

// Οι «ιστορίες» του demo: κρίσιμες αλλαγές που δεν ζήτησε κανείς
const free = (pred) => prev.find((d) => pred(d) && !requests.some((r) => r.id === d[COL.tag]) && !removeIds.includes(d[COL.tag]));
const accidents = [
  [free((d) => d[COL.roomName] === "MAIN ELECTRICAL ROOM" && d[COL.fire] === "90"), COL.fire, "60"],     // lost fire rating
  [free((d) => d[COL.panic] === "YES" && d[COL.roomName] === "BOH CORRIDOR"), COL.panic, "NO"],         // escape door without a panic bar
  [free((d) => d[COL.smoke] === "YES" && d[COL.roomName] === "ELEVATOR LOBBY"), COL.smoke, "NO"],
  [free((d) => d[COL.model] === "SINGLE" && d[COL.dw] === 920 && d[COL.roomName] === "OFFICE"), COL.dw, 820], // narrower clear opening
  [free((d) => d[COL.roomName] === "STAIR" && d[COL.hand] === "LEFT"), COL.hand, "RIGHT"],               // handing flipped on a stair door
  [free((d) => d[COL.roomName] === "CONFERENCE"), COL.roomName, "MEETING ROOM"],
];
for (const [d, col, to] of accidents) {
  if (!d) continue;
  const id = d[COL.tag];
  truth.unexpected.push({ id, col, from: C[id][col], to });
  C[id][col] = to;
}
const dupSrc = prev[2222];
const dupTag = dupSrc[COL.room] + [..."abcdefgh"].find((l) => !usedTags.has(dupSrc[COL.room] + l));
currFinal.push({ ...C[dupSrc[COL.tag]], [COL.tag]: dupTag });
truth.unexpectedAdded.push(dupTag);
const accidentIds = new Set(truth.unexpected.map((u) => u.id));
const lost = free((d) => d[COL.roomName] === "STAIR" && d !== dupSrc && !accidentIds.has(d[COL.tag]))[COL.tag]; // a door with no other planted change
currFinal = currFinal.filter((d) => d[COL.tag] !== lost);
truth.unexpectedRemoved.push(lost);

// ---------- Εγγραφή ----------
let noise = 0;
const REF_ROW = { [COL.sw]: 680, [COL.sh]: 1240, [COL.dw]: 600, [COL.dh]: 1200, [COL.model]: "SINGLE", [COL.func]: "Interior", [COL.acoustic]: "NO", [COL.fire]: "--", [COL.smoke]: "NO", [COL.frameMat]: "HM", [COL.leafMat]: "HM", [COL.wall]: "E15.1.3", [COL.wallTh]: 210 };
function toRows(list, { addNoise = false } = {}) {
  const rows = [[...COLUMNS], COLUMNS.map((c) => REF_ROW[c] ?? null)]; // as in the real file: row 2 is a reference row without a DOOR TAG
  const sorted = [...list].sort((a, b) => (a[COL.bldLvl] + a[COL.tag]).localeCompare(b[COL.bldLvl] + b[COL.tag]));
  for (const d of sorted) rows.push(COLUMNS.map((c) => {
    let v = d[c];
    if (addNoise && v !== "" && v != null) {
      if (v === "--" && chance(0.08)) { noise++; return null; }               // -- ↔ empty
      if (v === "YES" && chance(0.03)) { noise++; return "Yes"; }             // letter case
      if (typeof v === "number" && chance(0.02)) { noise++; return String(v); } // number stored as text
      if (typeof v === "string" && chance(0.002)) { noise++; return v + " "; }
    }
    return v === "" ? null : v;
  }));
  return rows;
}
writeXlsx(path.join(outDir, "BIM_Doors_W45.xlsx"), [{ name: "Door Schedule", rows: toRows(prev), freeze: { row: 1, col: 6 }, autoFilter: { row: 0 } }]);
writeXlsx(path.join(outDir, "BIM_Doors_W46.xlsx"), [{ name: "Door Schedule", rows: toRows(currFinal, { addNoise: true }), freeze: { row: 1, col: 6 }, autoFilter: { row: 0 } }]);
// Το target του υπευθύνου έχει ΑΛΛΗ μορφή από το BIM export, όπως στην πράξη:
// επικεφαλίδες σε δύο γραμμές με ομάδες (ενωμένα κελιά), ονόματα χωρίς κενά, γραμμή μονάδων «(mm)»,
// μια κενή γραμμή πριν από τα δεδομένα, και αριθμοί που κάπου κάπου είναι αποθηκευμένοι ως κείμενο.
const TARGET_LAYOUT = [
  [COL.bld, null, "BUILDING"], [COL.bldLvl, null, "BUILDING LEVEL"], [COL.level, null, "LEVEL"],
  [COL.room, null, "ROOMCODE"], [COL.roomName, null, "ROOMNAME"],
  [COL.tag, null, "DOORTAG"], [COL.type, null, "DOORTYPE"], [COL.detail, null, "DOORTYPEDETAILDRAWING ARC-580500-1"],
  [COL.sw, "STRUCTURALOPENING (FROMFFL)", "WIDTH", "(mm)"], [COL.sh, "STRUCTURALOPENING (FROMFFL)", "HEIGHT", "(mm)"],
  [COL.dw, "CLEAROPENING (FROMFFL)", "WIDTH", "(mm)"], [COL.dh, "CLEAROPENING (FROMFFL)", "HEIGHT", "(mm)"],
  [COL.model, null, "SINGLE/DOUBLEetc."], [COL.func, null, "EXTERNAL/INTERNAL"], [COL.hand, null, "HANDINGDIN"],
  [COL.acoustic, "PERFORMANCECRITERIA", "ACOUSTICRATING"], [COL.fire, "PERFORMANCECRITERIA", "FIRERATING"],
  [COL.reqClear, "PERFORMANCECRITERIA", "REQUIREDCLEAROPENING", "(mm)"], [COL.smoke, "PERFORMANCECRITERIA", "SMOKE DOOR"],
  [COL.vision, null, "VISIONPANEL"],
  [COL.frameType, "FRAME", "TYPE"], [COL.frameMat, "FRAME", "MATERIAL"], [COL.frameFin, "FRAME", "FINISH"],
  [COL.leafMat, "LEAF", "MATERIAL"], [COL.leafFin, "LEAF", "FINISH (bothsides)"],
  [COL.wall, "WALL", "TYPE"], [COL.wallTh, "WALL", "THICKNESS", "(mm)"],
  ...[COL.ral, COL.kick, COL.midrail, COL.sheet, COL.edge, COL.panic, COL.closer, COL.h1, COL.h2, COL.h3, COL.h4,
      COL.priority, COL.flush, COL.dropSeal, COL.lock, COL.security, COL.secEl, COL.contactTxt,
      COL.auto, COL.hold, COL.hw, COL.undercut, COL.detailDrawing, COL.comments].map((c) => [c, null, c.toUpperCase().replace(/\s+/g, "")]),
];
function targetSheet(list) {
  const r1 = [], r2 = [], r3 = [], merges = [];
  TARGET_LAYOUT.forEach(([, group, name, unit], i) => {
    r1.push({ v: group || name, s: "header" });
    r2.push({ v: group ? name : "", s: "header" });
    r3.push({ v: unit || "", s: "header" });
    if (!group) merges.push(`${indexToCol(i)}1:${indexToCol(i)}2`);
  });
  for (let i = 0; i < TARGET_LAYOUT.length; ) {        // groups are merged horizontally
    const g = TARGET_LAYOUT[i][1];
    let j = i;
    while (g && j + 1 < TARGET_LAYOUT.length && TARGET_LAYOUT[j + 1][1] === g) j++;
    if (g && j > i) merges.push(`${indexToCol(i)}1:${indexToCol(j)}1`);
    i = j + 1;
  }
  const rows = [r1, r2, r3, []];
  const sorted = [...list].sort((a, b) => (a[COL.bldLvl] + a[COL.tag]).localeCompare(b[COL.bldLvl] + b[COL.tag]));
  for (const d of sorted) rows.push(TARGET_LAYOUT.map(([c]) => {
    const v = d[c];
    if (v === "" || v == null) return null;
    return typeof v === "number" && chance(0.3) ? String(v) : v;   // «Text Number Conflict»
  }));
  return { name: "DOOR SCHEDULE", rows, merges, freeze: { row: 4, col: 6 }, autoFilter: { row: 3 },
           colWidths: TARGET_LAYOUT.map(([, g, n]) => Math.min(Math.max(String(n).length, 8), 22)) };
}
// Το αρχείο εργασίας του υπευθύνου έχει την ίδια μορφή με το BIM export.
// (Η «σχεδιαστική» μορφή του targetSheet είναι αυτή που στέλνεται στις ομάδες· την κρατάμε για το αρχείο προς τις ομάδες.)
writeXlsx(path.join(outDir, "Doors_Target.xlsx"), [{ name: "Door Schedule", rows: toRows(targetFinal), freeze: { row: 1, col: 6 }, autoFilter: { row: 0 } }]);
// ---------- BIM W47: η «επόμενη εβδομάδα», για το live demo (npm run demo:new-week) ----------
// Οι modelers διόρθωσαν τα περισσότερα, αλλά ξέφυγε ένα νέο λάθος. Δεν μπαίνει στο input· το φέρνει το demo:new-week.
{
  const w47 = currFinal.map((d) => ({ ...d }));
  const W = byTag(w47);
  for (const r of truth.pending.slice(0, 4)) if (W[r.id]) W[r.id][r.col] = r.to;            // 4 of the 6 pending ones
  for (const r of truth.wrongValue) if (W[r.id]) W[r.id][r.col] = r.to;                     // wrong values were fixed
  for (const u of truth.unexpected) if (W[u.id] && u.col !== COL.roomName) W[u.id][u.col] = u.from; // the "accidents" were reverted
  const fresh = prev.find((d) => d[COL.roomName] === "STAIR" && d[COL.fire] === "90" && !requests.some((r) => r.id === d[COL.tag]) && W[d[COL.tag]]);
  if (fresh) { W[fresh[COL.tag]][COL.fire] = "60"; truth.w47NewProblem = { id: fresh[COL.tag], col: COL.fire, from: "90", to: "60" }; }
  const demoDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "demo");
  fs.mkdirSync(demoDir, { recursive: true });
  const noiseW46 = noise;
  writeXlsx(path.join(demoDir, "BIM_Doors_W47.xlsx"), [{ name: "Door Schedule", rows: toRows(w47, { addNoise: true }), freeze: { row: 1, col: 6 }, autoFilter: { row: 0 } }]);
  noise = noiseW46; // the message below is about W46
}

truth.formattingNoise = noise; truth.requests = requests;
fs.writeFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), "ground_truth.json"), JSON.stringify(truth, null, 2));

console.log(`Wrote ${prev.length} doors × ${COLUMNS.length} columns to ${outDir}`);
console.log(`Requests: ${requests.length} values, +${newDoors.length} new doors, -${removeIds.length} removals`);
console.log(`In BIM W46: done ${truth.applied.length}, wrong value ${truth.wrongValue.length}, not done ${truth.pending.length}, unexpected ${truth.unexpected.length} (+1 new, -1 door), formatting noise ${noise}`);
