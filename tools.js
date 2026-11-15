// tools.js — Τα «χέρια» του Ergon: τα εργαλεία που μπορεί να χρησιμοποιήσει.
//
// Κάθε εργαλείο έχει:
//   name        → το όνομα που βλέπει το μοντέλο
//   description → εξήγηση, ώστε το μοντέλο να ξέρει ΠΟΤΕ να το χρησιμοποιήσει
//   parameters  → τι παραμέτρους δέχεται (σε μορφή JSON Schema)
//   run         → η συνάρτηση που εκτελείται πραγματικά. Δέχεται (args, ctx):
//                 ctx.jobId είναι η δουλειά που τρέχει (αν τρέχει κάποια).
//   jobOnly     → (προαιρετικό) το εργαλείο φαίνεται μόνο όταν τρέχει μια δουλειά
//
// Για να προσθέσεις δικό σου εργαλείο, αντέγραψε ένα από τα παρακάτω και άλλαξέ το.

import fs from "node:fs/promises";
import path from "node:path";
import { remember, writePlaybook } from "./memory.js";
import { listInput, readTable, tableToText, compareTables, diffToText, inputPath } from "./files.js";
import { doorTools } from "./doors/tools.js";

const OUTPUT_DIR = path.resolve("output");

export const tools = [
  {
    name: "ask_user",
    // Ειδικό εργαλείο: δεν έχει run εδώ. Το χειρίζεται το agent.js,
    // γιατί πρέπει να περιμένει την απάντηση του χρήστη (από τη σελίδα ή το terminal).
    interactive: true,
    description:
      "Asks the user clarification questions. Allowed ONLY once and ONLY at the start, before any other tool. " +
      "Use it only if, without the answer, a wrong assumption would spoil the job: personal preferences, a very unclear goal, " +
      "or permission for actions that cannot be undone. Do NOT ask what you can find with another tool, or small details (file name, format). " +
      "Think ahead about everything you will need for the WHOLE job and ask it all together (1 to 3 questions). " +
      "For things that may come up midway, ask for the criterion now (e.g. \"if I find several options, what matters most?\"). " +
      "If the goal is clear, do not use it at all.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 to 3 questions, all together.",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "A short, specific question" },
              options: { type: "array", items: { type: "string" }, description: "2 to 4 short options" },
              recommended: { type: "string", description: "The option you recommend (one of the options)" },
            },
            required: ["question", "options", "recommended"],
          },
        },
      },
      required: ["questions"],
    },
  },
  {
    name: "remember",
    description:
      "Saves to general memory something that FUTURE, DIFFERENT jobs will need: lasting preferences of the user " +
      "(language, format, style) or stable facts about them. Not results, not things that only concern the current job " +
      "(those go in the playbook), no passwords or sensitive data. Use it rarely: one short sentence per note.",
    parameters: {
      type: "object",
      properties: { note: { type: "string", description: "One short sentence, e.g. \"The user wants reports in English\"" } },
      required: ["note"],
    },
    async run({ note }) {
      return remember(note);
    },
  },
  {
    name: "update_playbook",
    jobOnly: true,
    description:
      "Updates the playbook of the current job: how this job is done, so you do it better and faster next time. " +
      "Call it ONCE at the end, after you have finished and checked the job. Write the WHOLE new playbook (it replaces the old one), " +
      "keeping the same sections: Steps that work, Data, Output format, Pitfalls, Checks. " +
      "Keep what still holds, add what you learned today, fix what turned out wrong. Short and practical (up to ~40 lines). " +
      "Write the procedure, not this week's results.",
    parameters: {
      type: "object",
      properties: { content: { type: "string", description: "The complete new playbook in Markdown" } },
      required: ["content"],
    },
    async run({ content }, ctx = {}) {
      if (!ctx.jobId) return "No job is running, so there is no playbook to update.";
      return writePlaybook(ctx.jobId, content);
    },
  },
  {
    name: "get_current_time",
    description: "Returns the current date, day and time (Athens time). Use it whenever the goal involves dates, deadlines, \"today\", \"tomorrow\" or how long until something.",
    parameters: { type: "object", properties: {} },
    async run() {
      const now = new Date();
      const local = now.toLocaleString("en-GB", {
        timeZone: "Europe/Athens",
        weekday: "long", year: "numeric", month: "long", day: "numeric",
        hour: "2-digit", minute: "2-digit",
      });
      return `${local} (Athens time)`;
    },
  },
  {
    name: "list_input_files",
    description: "Lists the files the user has put in the input folder (name, size, last change). Start here when the goal involves the user's files.",
    parameters: { type: "object", properties: {} },
    async run() {
      const files = await listInput();
      if (!files.length) return "The input folder is empty. The user needs to put their files there.";
      return files
        .map((f) => `${f.name} · ${Math.ceil(f.size / 1024)} KB · ${f.modified.toLocaleString("en-GB", { timeZone: "Europe/Athens" })}`)
        .join("\n");
    },
  },
  {
    name: "read_input_file",
    description:
      "Reads a file from the input folder. Excel (.xlsx) and CSV come back as a table with numbered rows (row 1 is usually the headers). " +
      "Also supports .txt, .md, .json. For Excel files with several sheets, give the sheet name in sheet.",
    parameters: {
      type: "object",
      properties: {
        filename: { type: "string", description: "File name inside input, e.g. doors.xlsx" },
        sheet: { type: "string", description: "Optional: Excel sheet name" },
      },
      required: ["filename"],
    },
    async run({ filename, sheet }) {
      const ext = path.extname(String(filename)).toLowerCase();
      if ([".md", ".json"].includes(ext)) return (await fs.readFile(inputPath(filename), "utf8")).slice(0, 6000);
      const { sheets } = await readTable(filename);
      const names = sheets.map((s) => s.name);
      const chosen = sheet ? sheets.filter((s) => s.name.toLowerCase() === String(sheet).toLowerCase()) : sheets;
      if (!chosen.length) return `There is no sheet "${sheet}". Sheets: ${names.join(", ")}`;
      const perSheet = Math.max(30, Math.floor(150 / chosen.length));
      return (sheets.length > 1 ? `Sheets: ${names.join(", ")}\n\n` : "") +
        chosen.map((s) => `### ${s.name} (${s.rows.length} rows)\n${tableToText(s.rows, perSheet)}`).join("\n\n");
    },
  },
  {
    name: "compare_files",
    description:
      "Compares two tables (Excel or CSV) from the input folder, e.g. the old and new version of a file. " +
      "The comparison is done exactly, in code: it finds new rows, removed rows, changed cells and new columns. " +
      "Use it instead of comparing yourself. Rows are matched by a key column (e.g. a code); if you don't give it, it is found automatically.",
    parameters: {
      type: "object",
      properties: {
        old_file: { type: "string", description: "The old version, e.g. doors_v1.xlsx" },
        new_file: { type: "string", description: "The new version, e.g. doors_v2.xlsx" },
        key_column: { type: "string", description: "Optional: name of the key column, e.g. Code" },
        sheet: { type: "string", description: "Optional: Excel sheet name (otherwise the first)" },
      },
      required: ["old_file", "new_file"],
    },
    async run({ old_file, new_file, key_column, sheet }) {
      const pick = (t) => (sheet ? t.sheets.find((s) => s.name.toLowerCase() === String(sheet).toLowerCase()) : t.sheets[0]);
      const a = pick(await readTable(old_file));
      const b = pick(await readTable(new_file));
      if (!a || !b) throw new Error(`Sheet "${sheet}" was not found in both files.`);
      return diffToText(compareTables(a.rows, b.rows, key_column));
    },
  },
  // Εργαλεία για door schedules (doors/tools.js)
  ...doorTools,
  {
    name: "fetch_url",
    description: "Reads a web page and returns its text (no HTML). Use it ONLY for addresses the user gave you or that you found inside a page you read. Do not guess addresses.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "The full address, e.g. https://example.com" } },
      required: ["url"],
    },
    async run({ url }) {
      const res = await fetch(url, { headers: { "user-agent": "ergon/1.0" } });
      // Αν η σελίδα δεν υπάρχει, επιστρέφουμε σύντομο μήνυμα αντί για όλη τη σελίδα σφάλματος:
      // γλιτώνουμε tokens και το μοντέλο καταλαβαίνει αμέσως τι έγινε.
      if (!res.ok) return `Error: the page did not load (HTTP ${res.status}). Do not try other addresses at random.`;
      const html = await res.text();
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return text.slice(0, 6000); // cut so the model's context does not fill up
    },
  },
  {
    name: "write_file",
    description: "Saves text to a file in the output folder. Useful for reports and results.",
    parameters: {
      type: "object",
      properties: {
        filename: { type: "string", description: "File name, e.g. report.md" },
        content: { type: "string", description: "The file content" },
      },
      required: ["filename", "content"],
    },
    async run({ filename, content }) {
      const file = safePath(filename);
      await fs.mkdir(OUTPUT_DIR, { recursive: true });
      await fs.writeFile(file, content, "utf8");
      return `Saved: output/${path.basename(file)}`;
    },
  },
  {
    name: "read_file",
    description: "Reads a file from the output folder.",
    parameters: {
      type: "object",
      properties: { filename: { type: "string" } },
      required: ["filename"],
    },
    async run({ filename }) {
      return fs.readFile(safePath(filename), "utf8");
    },
  },
  {
    name: "list_files",
    description: "Lists the files in the output folder.",
    parameters: { type: "object", properties: {} },
    async run() {
      await fs.mkdir(OUTPUT_DIR, { recursive: true });
      const files = await fs.readdir(OUTPUT_DIR);
      return files.length ? files.join("\n") : "(the folder is empty)";
    },
  },
];

// Επιτρέπουμε αρχεία ΜΟΝΟ μέσα στο output, για να μη γράψει το agent όπου να 'ναι.
function safePath(filename) {
  return path.join(OUTPUT_DIR, path.basename(String(filename || "untitled.txt")));
}
