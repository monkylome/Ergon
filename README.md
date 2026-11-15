# Ergon

**An AI agent for construction teams. Its first specialisation: the weekly door check on large projects, so the door manager doesn't have to do it by hand.**

*«Έργον» is ancient Greek for «work».* · Hackathon AI Summit, Athens 2026 (14–15 Nov)

▶ **Demo video:** https://youtu.be/yt13mQOfvy0

---

## Monday morning, without Ergon

You're the door manager on a large hotel project. The building has **5,000 doors**, and each door has **about 50 details**: size, fire rating, handle, lock, which way it opens, and so on.

Architects, electricians and fire consultants all work on the same 3D model. Every week a new version comes out, as a big Excel file. You have to find out:

- Did they make the changes you asked for?
- Did they make any of them **wrong**?
- Did anything change that **nobody asked for**?

You do it by hand, with Excel formulas, for hours. And the one change you miss could be the one that matters: a stair door that quietly went from 90 to 60 minutes of fire protection.

## Monday morning, with Ergon

At 9:00 Ergon notices a new file in the folder and gets to work. By the time you've had your coffee:

- **Your report is ready.** Fire and safety problems at the top, under **LIFE SAFETY – STOP**:
  > 🔴 06S1a · FIRE RATING (MIN.): 90 → 60 (nobody asked for this)
- **Every request is ticked off:** ✓ done (53) · ✗ done wrong (3) · ⏳ not done yet (6) · ⚠ changed by itself (6).
- **Every door is checked against simple rules,** even doors nobody touched. For example, *"a fire door needs a door closer"*. In the demo it even finds three mistakes in the manager's own list.
- **Each team gets only its own part on their phone.** The fire consultant gets the fire issues; the electricians get the access-control issues. Nobody has to read 5,000 rows.
- **The Excel file is ready,** with every change coloured, plus a list of exactly what to fix in the 3D model.
- **Every week is kept.** Each check's report, Excel, numbers and the exact message each team received (who, when, which channel), and exactly which files were checked (with a fingerprint) and who started the check, are saved per project in `reports/<project>/`, with a history table you can open from the page (📁 Files → Reports archive). Set the project name with `PROJECT_NAME` in `.env`.

If Ergon isn't sure about something, it **asks you on your phone** with two buttons, the way a good colleague would. If you don't answer in 30 minutes, it picks the safe option and says so.

## How it works

1. **New file arrives.** Every Monday at 9:00 Ergon looks at the `input` folder. Nothing new? It stops and leaves a note. No AI is used for this.
2. **Code compares.** Last week's file, this week's file and the manager's list are compared value by value, and every door is checked against the rules.
3. **The AI explains.** It gets only the findings (a few KB), writes the report with the important things first, and decides what to tell whom.
4. **Everyone hears.** The Excel goes to `output`, each team gets its part (Telegram, email or its own AI agent), and the manager gets a summary.

## It learns

- After the first week, Ergon writes down for itself how the job is done, and does it faster after that.
- When you give a thumbs-down with a note, like *"always put fire issues first"*, Ergon turns it into a rule and follows it every week.
- Everything it learns is plain text: you can read it, change it, or delete it.

## Can we trust the numbers?

Yes, because **the AI doesn't do the counting.** Ordinary code compares all 250,000 values in about 2 seconds. It knows that `2440` and `"2440"` are the same, and that `--` and an empty cell both mean "nothing". The AI only gets the short list of findings and writes the summary.

> **The code does the counting. The AI does the explaining.**

## Try it

You need [Node.js](https://nodejs.org) 20 or newer and one AI key. Nothing else to install.

**Get an AI key (free):** go to [Google AI Studio](https://aistudio.google.com) → **Get API key** → **Create API key**. (Groq or Claude keys work too.)

```bash
cp .env.example .env     # make your settings file; open it and paste your key after GEMINI_API_KEY=, and set PROVIDER=gemini
npm run demo:reset       # creates a pretend project: 5,000 made-up doors, two weekly versions and the manager's list
npm start                # opens Ergon at http://localhost:3000
```

In the box, type what you want done, for example:

> *Run the weekly door check on the files in input and notify the teams.*

Then press the **⚙ gear** button (Start). It spins while Ergon works.

**To see "next Monday":**

```bash
npm run demo:new-week    # drops next week's file into the folder; press the gear and Ergon sees there is something new
```

**To check without any AI at all:**

```bash
npm run doors -- weekly BIM_Doors_W45.xlsx BIM_Doors_W46.xlsx Doors_Target.xlsx
```

**If something doesn't work**

| You see | Do this |
|---|---|
| The brain button is grey | The key is missing from `.env`. Add it and restart with `npm start` |
| "No new data" | Nothing changed in `input` since the last run. Press **Run anyway**, or `npm run demo:new-week` |
| Error 429 (too many requests) | The free AI plan hit its limit. Wait a minute, or click another brain |
| `bad option: --env-file` | Your Node.js is too old. Install version 20 or newer |

## Extras

| You want… | Do this |
|---|---|
| Messages on Telegram | Create a bot with @BotFather, paste its token in `.env`, copy `teams.example.json` to `teams.json`, send the bot a message, then `npm run telegram:chats` to see the chat number to paste in |
| It to run by itself every Monday | On the page: choose a job → tick the days → set the time → **Save**. Then `npm run schedule:install` (Mac) so it runs even when the page is closed |
| The company's own AI assistant to use it | Ergon talks to other AI agents both ways: they can **ask** it (MCP, `mcp.js`), and it can **tell** them what it found (A2A: put a team's agent address in `teams.json`) |
| To keep the data inside the company | Choose **Ollama · local** as the brain: the AI runs on the company's own computer, and nothing leaves the office |

## Beyond doors

Doors are the first specialisation, not the limit. The engine works on any construction schedule with one unique code per row: **windows, steel, timber, equipment**. What changes from trade to trade is plain text, not code:

| For a new trade you add… | Example for windows |
|---|---|
| **Rules** (`rules.default.json`) | Acoustic rating on façades facing the road ≥ 38 dB; U-value ≤ 1.4 |
| **Teams and their columns** (`teams.json`) | Façade consultant, glazing supplier, architects |
| **Column names** it should recognise | "GLASS TYPE" = "GLAZING" |

Today Ergon is built and tested in depth for doors on large projects; other trades are the next step.

## What's safe

- **All demo data is made up.** It has the same shape as a real project's list, but no real doors.
- Ergon **only reads** from the `input` folder and **only writes** to the `output` folder. It never changes the original files.
- The AI never sees the whole list, only the findings.
- Passwords and keys stay in `.env`, on your computer. They never go to GitHub.
- **Sending to the teams can't be undone,** so Ergon shows a preview first and only sends when you say yes.

## What we brought, what we built here

Hackathon rules allow existing tools. Here's the honest split:

| Brought (a general agent kit we wrote before the event) | Built here (Sat 13:00 → Sun 18:00) |
|---|---|
| The basic agent: it thinks, uses tools, shows its steps live | **Everything about doors:** the comparison, the done / wrong / not done / changed-by-itself check, the safety rules, the coloured Excel and the list for the 3D model, reading files with different layouts and column names, the pretend 5,000-door project |
| A choice of AI brains: Groq, Claude, Ollama | **Gemini** as a brain (hackathon credits) |
| Memory, playbooks, thumbs-up/down rules | **Telegram:** a message per team, and questions with buttons when it runs alone |
| Running on a schedule, only when there's new data | **Talking to other agents** (MCP and A2A) |
| Simple tools: read files, write files | The result card, the Files panel and download links on the page |

## Where things are

| | |
|---|---|
| `doors/` | Everything about doors: comparison, rules, reports, team messages, demo data |
| `telegram.js` | Telegram messages and questions with buttons |
| `mcp.js` | Lets other AI agents ask Ergon |
| `public/` | The web page |
| `README.el.md` | The full guide, in Greek |
