// mcp.js: το Ergon ως «ειδικός» για άλλους agents, μέσω MCP (Model Context Protocol).
//
// Ο κεντρικός agent μιας εταιρείας (ή οποιοσδήποτε MCP client: Claude Desktop, Cursor, IDE agents…)
// ξεκινάει αυτό το αρχείο και καλεί τα εργαλεία του Ergon για schedules. Η σύγκριση γίνεται εδώ, τοπικά·
// στον άλλον agent επιστρέφουν μόνο τα ευρήματα.
//
// Ρύθμιση σε έναν MCP client (π.χ. claude_desktop_config.json):
//   { "mcpServers": { "ergon": { "command": "node", "args": ["/ΠΛΗΡΗΣ/ΔΙΑΔΡΟΜΗ/mcp.js"] } } }
//
// Πρωτόκολλο: JSON-RPC 2.0, ένα μήνυμα ανά γραμμή στο stdin/stdout (μεταφορά «stdio»).
// Το stdout είναι ΜΟΝΟ για μηνύματα του πρωτοκόλλου· ό,τι άλλο γράφεται στο stderr.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

// Οι MCP clients μας ξεκινάνε από οποιονδήποτε φάκελο: δουλεύουμε πάντα από τον φάκελο του Ergon,
// ώστε το input/output/memory να είναι τα σωστά, και φορτώνουμε μόνοι μας το .env.
const HERE = path.dirname(fileURLToPath(import.meta.url));
process.chdir(HERE);
if (fs.existsSync(".env")) {
  for (const line of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const { tools: allTools } = await import("./tools.js");
const EXPOSED = ["list_input_files", "compare_door_schedules", "weekly_door_check", "notify_teams", "add_check_rule", "set_column_mapping"];
const tools = allTools.filter((t) => EXPOSED.includes(t.name));

const log = (...a) => console.error("[ergon-mcp]", ...a);
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

let clientName = ""; // set by "initialize": the agent that connected to Ergon

async function handle(msg) {
  const { id, method, params = {} } = msg;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case "initialize":
      clientName = [params.clientInfo?.name, params.clientInfo?.version].filter(Boolean).join(" ");
      return reply(id, {
        protocolVersion: params.protocolVersion || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "ergon", version: "1.0.0" },
        instructions:
          "Ergon checks building schedules (doors, windows, equipment) exported from BIM/Revit. " +
          "Use weekly_door_check with last week's BIM export, this week's BIM export and the target schedule from the input folder. " +
          "Comparisons are exact (code, not a model); only the findings are returned. notify_teams sends results to project teams and cannot be undone: preview first (send=false).",
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, {
        tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })),
      });
    case "tools/call": {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const text = String(await tool.run(params.arguments || {}, { startedBy: `An agent over MCP${clientName ? ` (${clientName})` : ""}` }));
        return reply(id, { content: [{ type: "text", text }], isError: false });
      } catch (err) {
        // Σφάλμα εργαλείου: το επιστρέφουμε ως αποτέλεσμα, ώστε ο agent να το δει και να προσαρμοστεί
        return reply(id, { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true });
      }
    }
    default:
      if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, "Parse error"); }
  try { await handle(msg); } catch (err) { log(err.stack || err.message); if (msg.id != null) fail(msg.id, -32603, err.message); }
});
log(`ready · ${tools.length} tools · folder ${HERE}`);
