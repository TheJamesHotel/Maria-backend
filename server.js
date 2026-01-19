import express from "express";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json());

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const ASSISTANT_ID = process.env.ASSISTANT_ID;

if (!OPENAI_API_KEY) {
  console.error("Missing OPENAI_API_KEY");
  process.exit(1);
}
if (!ASSISTANT_ID) {
  console.error("Missing ASSISTANT_ID");
  process.exit(1);
}

const OPENAI_BASE = "https://api.openai.com/v1";

function openAIHeaders({ beta = true } = {}) {
  const headers = {
    Authorization: `Bearer ${OPENAI_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (beta) headers["OpenAI-Beta"] = "assistants=v2";
  return headers;
}

async function openAI(path, { method = "GET", body } = {}) {
  const res = await fetch(`${OPENAI_BASE}${path}`, {
    method,
    headers: openAIHeaders({ beta: true }),
    body: body ? JSON.stringify(body) : undefined,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("OpenAI error:", res.status, json);
    throw new Error(json?.error?.message || `OpenAI request failed: ${res.status}`);
  }
  return json;
}

// Healthcheck (handig voor Render)
app.get("/", (req, res) => {
  res.json({ ok: true, service: "maria-backend" });
});

// 1 endpoint: stuur message -> run -> antwoord terug
app.post("/chat", async (req, res) => {
  try {
    const { message, thread_id } = req.body || {};
    if (!message) return res.status(400).json({ error: "Missing 'message'" });

    // 1) thread maken (of hergebruiken)
    const thread = thread_id ? { id: thread_id } : await openAI("/threads", { method: "POST" });

    // 2) message toevoegen
    await openAI(`/threads/${thread.id}/messages`, {
      method: "POST",
      body: { role: "user", content: message },
    });

    // 3) run starten
    const run = await openAI(`/threads/${thread.id}/runs`, {
      method: "POST",
      body: { assistant_id: ASSISTANT_ID },
    });

    // 4) poll tot completed
    let status = run.status;
    let runData = run;

    const started = Date.now();
    while (status !== "completed" && status !== "failed" && status !== "cancelled" && status !== "expired") {
      if (Date.now() - started > 60000) throw new Error("Run timed out (60s)");
      await new Promise((r) => setTimeout(r, 800));
      runData = await openAI(`/threads/${thread.id}/runs/${run.id}`);
      status = runData.status;
    }

    if (status !== "completed") {
      return res.status(500).json({ error: `Run ended with status: ${status}`, run: runData, thread_id: thread.id });
    }

    // 5) messages ophalen en laatste assistant reply pakken
    const msgs = await openAI(`/threads/${thread.id}/messages`);
    const lastAssistant = msgs.data.find((m) => m.role === "assistant");

    const text =
      lastAssistant?.content?.[0]?.type === "text"
        ? lastAssistant.content[0].text.value
        : "(No text reply found)";

    res.json({ thread_id: thread.id, reply: text });
  } catch (err) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Maria backend listening on ${PORT}`));
