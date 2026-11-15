// llm.js — Μιλάει με τον «εγκέφαλο» (το μοντέλο AI).
//
// Το υπόλοιπο πρόγραμμα κρατάει το ιστορικό σε ΔΙΚΟ ΜΑΣ απλό σχήμα:
//   { role: "user", text }
//   { role: "assistant", text, toolCalls: [{ id, name, args }] }
//   { role: "tool", id, name, result }
// Εδώ το μεταφράζουμε στο σχήμα που θέλει κάθε πάροχος.
//
// Πάροχοι:
//   groq      → cloud, δωρεάν πακέτο (θέλει GROQ_API_KEY)
//   anthropic → Claude, cloud (θέλει ANTHROPIC_API_KEY)
//   gemini    → Google Gemini, cloud (θέλει GEMINI_API_KEY από το Google AI Studio)
//   ollama   → τοπικό μοντέλο: τα δεδομένα δεν φεύγουν από τον υπολογιστή/server της εταιρείας
//   mock      → ψεύτικο, για δοκιμές χωρίς κλειδί
// Ο προεπιλεγμένος ορίζεται με το PROVIDER στο .env· η σελίδα μπορεί να διαλέξει άλλον ανά στόχο.

const OLLAMA_URL = () => (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/$/, "");

export async function chat({ system, history, tools, provider }) {
  const p = provider || process.env.PROVIDER || "groq";
  if (p === "groq") {
    return chatOpenAICompatible({
      system, history, tools,
      url: "https://api.groq.com/openai/v1/chat/completions",
      headers: { Authorization: `Bearer ${need("GROQ_API_KEY")}` },
      model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    });
  }
  if (p === "gemini") {
    // Το Gemini έχει κι αυτό διεύθυνση «συμβατή με OpenAI»: ίδια γλώσσα με το Groq, άλλο κλειδί.
    return chatOpenAICompatible({
      system, history, tools,
      url: process.env.GEMINI_URL || "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      headers: { Authorization: `Bearer ${need("GEMINI_API_KEY")}` },
      model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
    });
  }
  if (p === "ollama") {
    // Το Ollama «μιλάει» την ίδια γλώσσα με το Groq (συμβατό με OpenAI), χωρίς κλειδί.
    return chatOpenAICompatible({
      system, history, tools,
      url: `${OLLAMA_URL()}/v1/chat/completions`,
      headers: {},
      model: process.env.OLLAMA_MODEL || "qwen3:8b",
    });
  }
  if (p === "anthropic") return chatAnthropic({ system, history, tools });
  if (p === "mock") return chatMock({ history });
  throw new Error(`Unknown provider: ${p}`);
}

// Ποιοι πάροχοι είναι διαθέσιμοι τώρα (για τις επιλογές στη σελίδα).
export async function listProviders() {
  const list = [
    {
      id: "groq", label: "Groq", where: "cloud",
      available: Boolean(process.env.GROQ_API_KEY),
      reason: "GROQ_API_KEY is missing from .env",
    },
    {
      id: "anthropic", label: "Claude", where: "cloud",
      available: Boolean(process.env.ANTHROPIC_API_KEY),
      reason: "ANTHROPIC_API_KEY is missing from .env",
    },
    {
      id: "gemini", label: "Gemini", where: "cloud",
      available: Boolean(process.env.GEMINI_API_KEY),
      reason: "GEMINI_API_KEY is missing from .env",
    },
    {
      id: "ollama", label: "Ollama", where: "local",
      available: await ollamaRunning(),
      reason: `Ollama is not running at ${OLLAMA_URL()}. It needs to be installed on a computer or server with enough memory.`,
    },
  ];
  if ((process.env.PROVIDER || "groq") === "mock") {
    list.push({ id: "mock", label: "Test", where: "test", available: true, reason: "" });
  }
  return list;
}

async function ollamaRunning() {
  try {
    const res = await fetch(`${OLLAMA_URL()}/api/tags`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------- Πάροχοι «συμβατοί με OpenAI» (Groq, Ollama, …) ----------
async function chatOpenAICompatible({ system, history, tools, url, headers, model }) {
  const messages = [{ role: "system", content: system }];
  for (const m of history) {
    if (m.role === "user") messages.push({ role: "user", content: m.text });
    if (m.role === "assistant") {
      messages.push({
        role: "assistant",
        content: m.text || "",
        ...(m.toolCalls.length && {
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.args) },
            // Το Gemini στέλνει μια «υπογραφή σκέψης» μαζί με κάθε κλήση εργαλείου και τη θέλει πίσω
            // στο επόμενο βήμα, αλλιώς βγάζει σφάλμα. Οι άλλοι πάροχοι δεν τη στέλνουν, άρα δεν μπαίνει.
            ...(c.extra && { extra_content: c.extra }),
          })),
        }),
      });
    }
    if (m.role === "tool") messages.push({ role: "tool", tool_call_id: m.id, content: m.result });
  }

  const data = await post(url, headers, {
    model,
    temperature: 0.2,
    messages,
    tools: tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    })),
  });

  const msg = data.choices[0].message;
  return {
    text: msg.content || "",
    toolCalls: (msg.tool_calls || []).map((c, i) => ({
      id: c.id || `call_${Date.now()}_${i}`,
      name: c.function.name,
      args: typeof c.function.arguments === "string" ? safeJSON(c.function.arguments) : c.function.arguments || {},
      ...(c.extra_content && { extra: c.extra_content }),
    })),
  };
}

// ---------- Anthropic (Claude) ----------
async function chatAnthropic({ system, history, tools }) {
  const messages = [];
  for (const m of history) {
    if (m.role === "user") messages.push({ role: "user", content: m.text });
    if (m.role === "assistant") {
      const content = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const c of m.toolCalls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
      messages.push({ role: "assistant", content });
    }
    if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: m.id, content: m.result };
      // Το Claude θέλει όλα τα αποτελέσματα εργαλείων μαζί σε ένα μήνυμα "user".
      const last = messages[messages.length - 1];
      if (last?.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else messages.push({ role: "user", content: [block] });
    }
  }

  const data = await post(
    "https://api.anthropic.com/v1/messages",
    { "x-api-key": need("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" },
    {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      max_tokens: 4096,
      system,
      messages,
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
    }
  );

  return {
    text: data.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"),
    toolCalls: data.content
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, args: b.input })),
  };
}

// ---------- Mock: ψεύτικο μοντέλο για να δοκιμάσεις χωρίς κλειδί ----------
async function chatMock({ history }) {
  await new Promise((r) => setTimeout(r, 600));
  const goal = history[0].text;
  const toolsUsed = history.filter((m) => m.role === "tool").length;
  if (toolsUsed === 0) {
    return { text: "First I'll see which files there are.", toolCalls: [{ id: "mock1", name: "list_files", args: {} }] };
  }
  if (toolsUsed === 1) {
    return {
      text: "Now I'll write a file with the goal.",
      toolCalls: [{ id: "mock2", name: "write_file", args: { filename: "mock-report.md", content: `# Goal\n\n${goal}\n` } }],
    };
  }
  return { text: "Done! (That was the test model: add a key for the real one.)", toolCalls: [] };
}

// ---------- Βοηθητικά ----------
async function post(url, headers, body) {
  // Τα δωρεάν πακέτα έχουν όρια. Αν πάρουμε 429 (πάρα πολλά αιτήματα), περιμένουμε και ξαναδοκιμάζουμε.
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new Error(`Could not reach the provider at ${new URL(url).origin}. Is it running? (${err.message})`);
    }
    if (res.ok) return res.json();
    const errText = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      // Αν ο πάροχος λέει πόσο να περιμένουμε («try again in 2.3s»), το ακολουθούμε.
      // (Groq: «try again in 2.3s» · Gemini: «Please retry in 12.3s» ή "retryDelay": "12s")
      const hinted = Number((errText.match(/(?:try again|retry) in ([\d.]+)s/i) || errText.match(/"retryDelay"\s*:\s*"([\d.]+)s"/) || [])[1]);
      const wait = hinted ? Math.ceil(hinted) + 1 : attempt * 10;
      console.log(`⏳ Error ${res.status}, retrying in ${wait} seconds...`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(`API error (${res.status}): ${errText.slice(0, 500)}`);
  }
}

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is missing from the .env file`);
  return v;
}

function safeJSON(s) {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}
