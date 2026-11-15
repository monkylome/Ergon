// telegram.js: το Ergon στο Telegram. Χωρίς βιβλιοθήκες: το Bot API είναι απλές κλήσεις HTTPS.
//
//   sendTelegram(chat, text, file)  → μήνυμα (και αρχείο)
//   telegramAsk(questions, …)       → ερωτήσεις με κουμπιά· περιμένει απάντηση ή λήξη χρόνου
//   telegramChats()                 → ποιοι έχουν στείλει μήνυμα στο bot (για να βρεις τα chat id)
//   ownerChat()                     → το chat του υπευθύνου (TELEGRAM_OWNER_CHAT στο .env,
//                                     ή η ομάδα με "owner": true στο teams.json)

import fs from "node:fs";
import path from "node:path";

const API = () => (process.env.TELEGRAM_API_URL || "https://api.telegram.org").replace(/\/$/, "");

export async function telegram(method, body, isForm = false) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is missing from .env");
  const res = await fetch(`${API()}/bot${token}/${method}`, isForm
    ? { method: "POST", body }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  return data.result;
}

export async function sendTelegram(chatId, text, file) {
  // Το Telegram δέχεται έως 4096 χαρακτήρες ανά μήνυμα.
  const msg = text.length > 4000 ? text.slice(0, 3950) + "\n…(more in the attached report)" : text;
  await telegram("sendMessage", { chat_id: chatId, text: msg, disable_web_page_preview: true });
  if (file && fs.existsSync(file)) {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("document", new Blob([fs.readFileSync(file)]), path.basename(file));
    await telegram("sendDocument", form, true);
  }
}

export async function telegramChats() {
  const updates = await telegram("getUpdates", { timeout: 0 });
  const seen = new Map();
  for (const u of updates) {
    const m = u.message || u.channel_post || u.my_chat_member;
    const c = m?.chat;
    if (c && !seen.has(c.id)) seen.set(c.id, { id: c.id, type: c.type, name: c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username });
  }
  return [...seen.values()];
}

export function ownerChat() {
  if (process.env.TELEGRAM_OWNER_CHAT) return process.env.TELEGRAM_OWNER_CHAT;
  try {
    const t = JSON.parse(fs.readFileSync(path.resolve("teams.json"), "utf8"));
    return (t.teams || []).find((x) => x.owner && x.telegram)?.telegram || null;
  } catch {
    return null;
  }
}

// Ρωτάει τον υπεύθυνο στο Telegram. Κάθε ερώτηση γίνεται ένα μήνυμα με κουμπιά (η προτεινόμενη με ⭐).
// Μπορεί και να γράψει δική του απάντηση: πάει στην πρώτη ερώτηση που δεν έχει απαντηθεί.
// Επιστρέφει πίνακα απαντήσεων (null όπου δεν απάντησε μέχρι τη λήξη) — όπως το ask της σελίδας.
export async function telegramAsk(questions, { chatId = ownerChat(), timeoutMs, title = "Ergon" } = {}) {
  if (!chatId || !process.env.TELEGRAM_BOT_TOKEN) return null;
  const minutes = Number(process.env.ASK_TIMEOUT_MINUTES || 30);
  const deadline = Date.now() + (timeoutMs ?? minutes * 60 * 1000);

  // Αγνοούμε ό,τι είχε σταλεί στο bot πριν από τώρα.
  const old = await telegram("getUpdates", { offset: -1, timeout: 0 });
  let offset = old.length ? old[old.length - 1].update_id + 1 : 0;

  const answers = questions.map(() => null);
  const sent = [];
  await telegram("sendMessage", { chat_id: chatId, text: `❓ ${title} needs your input before it continues (${questions.length} question${questions.length > 1 ? "s" : ""}). If you don't answer within ${minutes} min, it continues with ⭐.` });
  for (const [i, q] of questions.entries()) {
    const keyboard = q.options.map((o, j) => [{ text: (o === q.recommended ? "⭐ " : "") + o, callback_data: `q${i}:${j}` }]);
    const m = await telegram("sendMessage", { chat_id: chatId, text: `${i + 1}. ${q.question}`, reply_markup: { inline_keyboard: keyboard } });
    sent.push(m.message_id);
  }

  const close = async (i, answer) => {
    answers[i] = answer;
    await telegram("editMessageText", { chat_id: chatId, message_id: sent[i], text: `${i + 1}. ${questions[i].question}\n✓ ${answer}` }).catch(() => {});
  };

  while (answers.some((a) => a === null) && Date.now() < deadline) {
    const wait = Math.max(1, Math.min(25, Math.floor((deadline - Date.now()) / 1000)));
    let updates = [];
    try { updates = await telegram("getUpdates", { offset, timeout: wait, allowed_updates: ["message", "callback_query"] }); }
    catch { await new Promise((r) => setTimeout(r, 3000)); continue; }
    for (const u of updates) {
      offset = u.update_id + 1;
      const cb = u.callback_query;
      if (cb && String(cb.message?.chat?.id) === String(chatId)) {
        const m = /^q(\d+):(\d+)$/.exec(cb.data || "");
        await telegram("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
        if (m && answers[+m[1]] === null) await close(+m[1], questions[+m[1]].options[+m[2]]);
      }
      const msg = u.message;
      if (msg?.text && String(msg.chat.id) === String(chatId) && !msg.text.startsWith("/")) {
        const i = answers.findIndex((a) => a === null);
        if (i >= 0) await close(i, msg.text.trim());
      }
    }
  }
  const missing = answers.filter((a) => a === null).length;
  await telegram("sendMessage", {
    chat_id: chatId,
    text: missing ? `⏱ No answer to ${missing} question(s): continuing with ⭐.` : "👍 Thanks, continuing.",
  }).catch(() => {});
  return answers;
}
