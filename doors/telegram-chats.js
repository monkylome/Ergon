// npm run telegram:chats → δείχνει ποιοι έχουν στείλει μήνυμα στο bot, με το chat id τους.
// Κάθε μέλος ομάδας (ή μια ομαδική συνομιλία με το bot μέσα) στέλνει πρώτα ένα μήνυμα στο bot, π.χ. /start.
import { telegramChats } from "./notify.js";
try {
  const chats = await telegramChats();
  if (!chats.length) console.log("Nobody has messaged the bot yet. Open the bot in Telegram, press Start, and run this command again.");
  for (const c of chats) console.log(`${c.id}\t${c.type}\t${c.name || ""}`);
  if (chats.length) console.log("\nPut the chat id (first column) in the team's \"telegram\" field in teams.json.");
} catch (e) {
  console.error("Error:", e.message);
  process.exit(1);
}
