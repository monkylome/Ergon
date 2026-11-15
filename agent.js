// agent.js — Η «καρδιά» του Ergon: ο βρόχος.
//
//   1. Δίνουμε στο μοντέλο τον στόχο και τη λίστα με τα εργαλεία.
//   2. Το μοντέλο απαντάει: είτε «κάλεσε αυτό το εργαλείο» είτε «τελείωσα».
//   3. Αν ζήτησε εργαλείο, το εκτελούμε και του δίνουμε το αποτέλεσμα.
//   4. Επαναλαμβάνουμε μέχρι να τελειώσει (ή να φτάσουμε το όριο βημάτων).
//
// Δύο φάσεις:
//   Φάση 1 (διευκρίνιση): το Ergon μπορεί να κάνει ερωτήσεις, μία φορά, όλες μαζί.
//   Φάση 2 (εκτέλεση): μόλις χρησιμοποιήσει οποιοδήποτε άλλο εργαλείο, δουλεύει μόνο του μέχρι το τέλος.

import { chat } from "./llm.js";
import { tools } from "./tools.js";
import { buildContext, saveAnswers, logRun } from "./memory.js";

const MAX_STEPS = 20;
const MAX_QUESTIONS = 3; // at most this many questions in the clarification phase

// Σε κάθε βήμα ξαναστέλνουμε ΟΛΟ το ιστορικό στο μοντέλο. Αν μεγαλώσει πολύ, ξεπερνάμε
// τα όρια του δωρεάν πακέτου (tokens ανά λεπτό). Γι' αυτό, όταν τα αποτελέσματα των εργαλείων
// ξεπεράσουν αυτό το μέγεθος, συντομεύουμε τα ΠΑΛΙΟΤΕΡΑ (τα πιο πρόσφατα μένουν ολόκληρα).
const HISTORY_BUDGET_CHARS = 14000;
const SHORT_RESULT_CHARS = 1200;

const SYSTEM_PROMPT = `You are Ergon, an autonomous AI agent. You are given a goal and you complete it yourself, end to end.
- Think about which steps are needed and use your tools.
- For the user's files: start with list_input_files. To compare two versions of a table ALWAYS use compare_files, never your own comparison: its numbers are exact.
- For schedules (doors, windows, equipment, BIM/Revit exports): use weekly_door_check when there are two BIM exports and a target, otherwise compare_door_schedules. Do not read these files whole with read_input_file: they have thousands of rows. The tool already makes the highlighted Excel; you write the short report: critical items first (fire rating, acoustics, dimensions, panic hardware), grouped, with each row's code exactly as in the result.
- In check reports, write what was found, not why it happened. Do not link findings to each other (e.g. "the values look swapped") without evidence from the tool; if you want to suggest a check, say clearly that it is a suggestion.
- Notifying teams (notify_teams): if the goal asks to notify the teams, sending cannot be undone. If there is no saved answer or rule that allows it, ask in the clarification phase (ask_user) whether to send, with "Preview only" as the recommended option. After the check, call notify_teams with send=false first, and with send=true only if you have permission. In the summary, say which team got how many findings and through which channel.
- Rule checks: the check tools also return ruleChecks (rules on every door). If the user describes, in their rules or feedback, a check of the form "if X then Y" for the doors, save it with add_check_rule so that it is checked in code from now on, and mention it.
- If columns were matched by assumption (assumedMatches) or some were not compared, mention it under "Assumptions". If the user has confirmed or corrected a mapping (e.g. in their rules), save it with set_column_mapping.
- Do not guess web addresses. Only read pages the user gave you or that you found inside a page. If you have no source, work with what you have and say so.
- Before each tool, write one short sentence saying what you are about to do and why.

TWO PHASES:
- Phase 1, clarification: if you need something only the user knows, ask with ask_user BEFORE anything else, once, all together. If the goal is clear, go straight ahead.
- Phase 2, execution: once you use any other tool, you do not ask again. If something unexpected comes up, choose the most sensible option yourself.
- In the final summary, write an "Assumptions" section with anything you decided on the user's behalf (if any).

FACTS AND SUGGESTIONS:
- Facts are dates, times, places, amounts, prices, names and anything you present as true. The accuracy rules below apply to them.
- Suggestions, plans and ideas (e.g. a schedule, a plan, a list of options) are made with common sense, like an experienced person: variety, a realistic order, no pointless repetition, suited to the occasion. You may use your general knowledge. Sources are inspiration, not a limit.
- Keep clearly apart what comes from a source and what is your own suggestion.

ACCURACY RULES (for facts):
- Write ONLY facts that are in the sources you read with your tools. Do not fill in from memory or assumption.
- If something is not in the source, write "Not stated" instead of guessing.
- Do not merge different things: if the source gives two places, dates or times for different events, keep them apart.
- Copy names, dates, times and amounts exactly as they are in the source.

MEMORY AND EXPERIENCE:
- Below there may be your memory, the job's playbook and the user's rules. Follow them: they are your experience. The user's rules always take priority.
- If the playbook says how the job is done, follow it instead of starting from scratch.
- If the user has already answered a question, do not ask it again.
- At the end of a recurring job, call update_playbook once with what you learned.
- Use remember only for lasting, general preferences of the user, and rarely.

CHECK BEFORE YOU FINISH:
- After you write a file, read it again with read_file.
- Compare every date, time, place and amount with the source. For suggestions, check they make sense (e.g. fit the time of day, are not pointlessly repeated, respect the user's answers). If you find a mistake or something not in the source, fix the file with a new write_file.
- In the final summary, say that you did the check and what you fixed (if anything).
- When you are done, write the short summary without calling another tool.
- Answer in the language of the goal (English unless the goal is written in another language).`;

// onEvent: καλείται σε κάθε βήμα, ώστε η σελίδα (ή το terminal) να δείχνει τι γίνεται.
// ask: συνάρτηση που δείχνει τις ερωτήσεις στον χρήστη και επιστρέφει τις απαντήσεις του
//      (ή null αν δεν απάντησε εγκαίρως). Αν λείπει, το Ergon δουλεύει χωρίς ερωτήσεις.
export async function runAgent(goal, onEvent = () => {}, { ask, provider, jobId, trigger = "manual" } = {}) {
  const history = [{ role: "user", text: goal }];
  const ctx = { jobId, startedBy: trigger === "schedule" ? "Schedule (automatic run)" : jobId ? "The page (a person pressed Start)" : "The page (one-off task)" };
  // Η μνήμη και το playbook φορτώνονται ΜΙΑ φορά στην αρχή, μαζί με τις οδηγίες.
  const memoryContext = await buildContext(jobId);
  const system = memoryContext ? `${SYSTEM_PROMPT}\n\n${memoryContext}` : SYSTEM_PROMPT;
  // Το update_playbook φαίνεται μόνο όταν τρέχει δουλειά.
  const activeTools = tools.filter((t) => !t.jobOnly || jobId);
  const written = new Set();

  const finish = async (text) => {
    // A tool can ask to keep the final report (e.g. the weekly check saves it in the reports archive).
    if (typeof ctx.onFinish === "function") { try { await ctx.onFinish(text); } catch { /* the report is still shown */ } }
    onEvent({ type: "done", text });
    await logRun({ kind: "run", trigger, jobId: jobId || null, goal, provider: provider || process.env.PROVIDER || "groq",
                   summary: String(text || "").replace(/\s+/g, " ").slice(0, 300), files: [...written] }).catch(() => {});
    return text;
  };
  let phase = "clarify"; // becomes "execute" with the first tool that is not a question
  onEvent({ type: "start", goal });

  for (let step = 1; step <= MAX_STEPS; step++) {
    compactHistory(history);
    const reply = await chat({ system, history, tools: activeTools, provider });
    history.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls });

    // Χωρίς κλήση εργαλείου = το agent θεωρεί ότι τελείωσε.
    if (reply.toolCalls.length === 0) return finish(reply.text);

    if (reply.text) onEvent({ type: "thought", step, text: reply.text });

    for (const call of reply.toolCalls) {
      const tool = activeTools.find((t) => t.name === call.name);
      let result;

      if (tool?.interactive) {
        result = await handleQuestions(call.args, phase, ask, onEvent, jobId);
        phase = "execute"; // once only: after the questions, execution starts
        history.push({ role: "tool", id: call.id, name: call.name, result });
        continue;
      }

      phase = "execute";
      onEvent({ type: "tool_call", step, name: call.name, args: call.args });
      try {
        result = tool ? String(await tool.run(call.args || {}, ctx)) : `There is no tool named ${call.name}`;
        if (call.name === "write_file" && call.args?.filename) written.add(String(call.args.filename));
        for (const m of result.matchAll(/output\/([^\s]+\.xlsx)/g)) written.add(m[1]); // Excel files from the schedule tools
      } catch (err) {
        // Δίνουμε το σφάλμα πίσω στο μοντέλο: συχνά καταλαβαίνει τι έγινε και δοκιμάζει κάτι άλλο.
        result = `Error: ${err.message}`;
      }
      onEvent({ type: "tool_result", step, name: call.name, result: result.slice(0, 500) });
      // Για τα εργαλεία των schedules η σελίδα δείχνει και μια κάρτα με τα αποτελέσματα (αριθμοί από κώδικα).
      if (["weekly_door_check", "compare_door_schedules", "notify_teams"].includes(call.name) && !result.startsWith("Error")) {
        try {
          const lines = result.split("\n");
          const json = call.name === "notify_teams" ? lines.slice(1).join("\n") : lines[lines.length - 1];
          const files = [...result.matchAll(/output\/([\w.\-]+\.(?:xlsx|csv))/g)].map((m) => m[1]);
          onEvent({ type: "card", step, name: call.name, data: JSON.parse(json), files, send: call.args?.send === true });
        } catch { /* no card: the text is already shown */ }
      }
      history.push({ role: "tool", id: call.id, name: call.name, result });
    }
  }

  return finish(`I stopped after ${MAX_STEPS} steps without finishing.`);
}

// Χειρίζεται το ask_user: ελέγχει τα «φρένα», ρωτάει και επιστρέφει τις απαντήσεις στο μοντέλο.
async function handleQuestions(args, phase, ask, onEvent, jobId) {
  if (phase !== "clarify") {
    return "No more questions allowed: you are in the execution phase. Choose the most sensible option yourself and mention it under \"Assumptions\".";
  }

  const questions = (Array.isArray(args?.questions) ? args.questions : [])
    .slice(0, MAX_QUESTIONS)
    .map((q) => {
      const options = (Array.isArray(q.options) ? q.options : []).map(String).slice(0, 4);
      const recommended = options.includes(q.recommended) ? q.recommended : options[0] || "";
      return { question: String(q.question || ""), options, recommended };
    })
    .filter((q) => q.question);

  if (questions.length === 0) return "No valid questions were given. Continue without them.";
  if (!ask) {
    return "The user is not available for questions. Continue with your recommended options and mention them under \"Assumptions\":\n" +
      questions.map((q) => `- ${q.question} → ${q.recommended}`).join("\n");
  }

  onEvent({ type: "question", questions });
  const answers = await ask(questions); // array of answers, or null if time ran out

  const final = questions.map((q, i) => {
    const a = answers?.[i];
    return a && String(a).trim()
      ? { question: q.question, answer: String(a).trim(), byUser: true }
      : { question: q.question, answer: q.recommended, byUser: false };
  });
  onEvent({ type: "answers", answers: final });
  // Σε επαναλαμβανόμενη δουλειά, κρατάμε τις απαντήσεις για να μη ρωτήσει ξανά.
  if (jobId) await saveAnswers(jobId, final).catch(() => {});

  return "Answers:\n" +
    final.map((f) => `- ${f.question} → ${f.answer}${f.byUser ? "" : " (no answer: use your recommendation and mention it under \"Assumptions\")"}`).join("\n") +
    "\nThe execution phase starts now: finish the job without further questions.";
}

// Συντομεύει τα παλιότερα αποτελέσματα εργαλείων όταν το ιστορικό μεγαλώνει πολύ.
function compactHistory(history) {
  const toolMsgs = history.filter((h) => h.role === "tool");
  let total = toolMsgs.reduce((sum, h) => sum + h.result.length, 0);
  // Τα 2 πιο πρόσφατα αποτελέσματα μένουν πάντα ολόκληρα.
  for (const msg of toolMsgs.slice(0, -2)) {
    if (total <= HISTORY_BUDGET_CHARS) break;
    if (msg.result.length <= SHORT_RESULT_CHARS) continue;
    total -= msg.result.length - SHORT_RESULT_CHARS;
    msg.result = msg.result.slice(0, SHORT_RESULT_CHARS) + " …[shortened to save space]";
  }
}
