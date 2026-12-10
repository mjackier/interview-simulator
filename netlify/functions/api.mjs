// AI Interview Simulator — serverless API (Netlify Functions v2)
// Routes: GET /api/health, POST /api/turn, POST /api/grade, POST /api/summary
// Works with either ANTHROPIC_API_KEY or OPENAI_API_KEY set in Netlify env vars.

export const config = { path: ["/api/health", "/api/turn", "/api/grade", "/api/summary"] };

const ANTHROPIC_KEY = () => process.env.ANTHROPIC_API_KEY || "";
const OPENAI_KEY = () => process.env.OPENAI_API_KEY || "";
const provider = () => (ANTHROPIC_KEY() ? "anthropic" : OPENAI_KEY() ? "openai" : null);
const model = () =>
  process.env.AI_MODEL || (provider() === "anthropic" ? "claude-haiku-5-5" : "gpt-4o-mini");

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const clip = (s, n = 3000) => String(s ?? "").slice(0, n);

const JSON_RULE = "\nOutput valid JSON only. Inside string values never use the double-quote character; use single quotes (e.g. 'um') instead.";

async function callLLM(opts) {
  try {
    return await callLLMOnce(opts);
  } catch (e) {
    if (e.code !== "bad_output" && !(e instanceof SyntaxError)) throw e;
    // one retry with a stricter reminder
    return await callLLMOnce({ ...opts, user: opts.user + "\n\nIMPORTANT: your previous reply was not valid JSON. Reply with valid JSON only, and use single quotes inside strings." });
  }
}

async function callLLMOnce({ system, user, maxTokens = 400, timeoutMs = 9000 }) {
  system = system + JSON_RULE;
  const p = provider();
  if (!p) throw Object.assign(new Error("No AI key configured"), { code: "no_key" });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res, data, text;
    if (p === "anthropic") {
      res = await fetch(`${(process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": ANTHROPIC_KEY(),
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: model(),
          max_tokens: maxTokens,
          system,
          messages: [{ role: "user", content: user }],
        }),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data?.error?.message || `AI error ${res.status}`), { code: "upstream", status: res.status });
      text = (data.content || []).map((c) => c.text || "").join("");
    } else {
      res = await fetch(`${(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${OPENAI_KEY()}` },
        body: JSON.stringify({
          model: model(),
          max_completion_tokens: maxTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data?.error?.message || `AI error ${res.status}`), { code: "upstream", status: res.status });
      text = data.choices?.[0]?.message?.content || "";
    }
    return parseJSON(text);
  } catch (e) {
    if (e.name === "AbortError") throw Object.assign(new Error("AI took too long to respond"), { code: "timeout" });
    throw e;
  } finally {
    clearTimeout(t);
  }
}

function parseJSON(text) {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e < s) throw Object.assign(new Error("AI returned an unreadable reply"), { code: "bad_output" });
  try {
    return JSON.parse(text.slice(s, e + 1));
  } catch {
    throw Object.assign(new Error("AI returned malformed JSON"), { code: "bad_output" });
  }
}

// ---------- prompts ----------
const STYLE = {
  friendly: "warm and encouraging, but still professional and probing",
  neutral: "professional, neutral and efficient, like a typical first-round interviewer",
  tough: "demanding and skeptical; you push hard on vague claims and ask for numbers and specifics",
};

function contextBlock(s = {}) {
  const lines = [];
  if (s.role) lines.push(`Target role: ${clip(s.role, 120)}`);
  if (s.level) lines.push(`Experience level: ${clip(s.level, 40)}`);
  if (s.focus?.length) lines.push(`Competencies to cover: ${s.focus.map((f) => clip(f, 40)).join(", ")}`);
  if (s.jd) lines.push(`Job description (excerpt):\n${clip(s.jd, 2500)}`);
  return lines.join("\n");
}

function interviewerSystem(s, name) {
  return `You are ${name}, an experienced hiring manager running a realistic spoken BEHAVIORAL interview ("Tell me about a time..." style).
${contextBlock(s) || "No specific role was given: ask broadly applicable behavioral questions."}
Your manner: ${STYLE[s.style] || STYLE.neutral}.
Rules:
- Everything you write is read aloud by text-to-speech. Use plain, natural spoken sentences. No lists, markdown, emojis, quotation marks around questions, or stage directions.
- Keep each turn under 60 words and ask exactly ONE question.
- Never coach, grade or praise heavily during the interview; feedback comes later.
- Never repeat a question that was already asked. Cover different competencies.
- If the candidate's answer is off-topic, empty or says they can't think of an example, respond like a real interviewer would (reassure briefly, rephrase or offer a simpler angle).
Reply with ONLY a JSON object: {"kind": "...", "say": "<everything you say aloud>", "question": "<just the question itself, without any greeting or acknowledgement>"}`;
}

function transcriptText(turns = []) {
  return turns
    .slice(-30)
    .map((t) => `${t.role === "interviewer" ? "Interviewer" : "Candidate"}: ${clip(t.text, 2500) || "(no answer)"}`)
    .join("\n");
}

async function handleTurn(b) {
  const s = b.settings || {};
  const name = clip(b.interviewerName || "Maya", 30);
  let instr;
  if (b.phase === "opening") {
    instr = `Start the interview: greet the candidate in one short sentence and introduce yourself by first name${s.role ? " and the role" : ""}, then ask the first behavioral question. Use "kind": "next".`;
  } else if (b.phase === "closing") {
    instr = `The interview is over. Briefly thank the candidate in one or two sentences and tell them their feedback report is ready. Use "kind": "close".`;
  } else {
    const opts = [];
    if (b.allowFollowup) opts.push(`"followup": ask ONE follow-up that references something specific they just said. Choose this when the answer was vague, used "we" without saying what they personally did, had no concrete result, or raised something worth probing.`);
    if (b.canNext) opts.push(`"next": give a very brief neutral acknowledgement (a few words) and then ask a NEW behavioral question on a different competency. This is main question ${Number(b.mainAsked) + 1} of ${Number(b.mainTotal)}.`);
    if (!opts.length) opts.push(`"close": thank them and end the interview in one or two sentences, telling them their feedback report is ready.`);
    instr = `The candidate just finished an answer. Choose one option:\n- ${opts.join("\n- ")}\nIf the answer was strong and complete, prefer moving on.`;
  }
  const user = `INTERVIEW SO FAR:\n${transcriptText(b.turns) || "(nothing yet)"}\n\nYOUR TASK: ${instr}`;
  const out = await callLLM({ system: interviewerSystem(s, name), user, maxTokens: 400 });
  const allowed = new Set(
    b.phase === "opening" ? ["next"] : b.phase === "closing" ? ["close"] :
    [b.allowFollowup && "followup", b.canNext && "next", !b.allowFollowup && !b.canNext && "close"].filter(Boolean)
  );
  let kind = String(out.kind || "").toLowerCase();
  if (!allowed.has(kind)) kind = [...allowed][0];
  const say = clip(String(out.say || "").replace(/[*#_`]/g, "").trim(), 600);
  if (!say) throw Object.assign(new Error("AI returned an empty question"), { code: "bad_output" });
  const question = clip(String(out.question || "").replace(/[*#_`]/g, "").trim(), 400);
  return { kind, say, question: kind === "close" ? "" : question || say };
}

async function handleGrade(b) {
  const s = b.settings || {};
  const m = b.metrics || {};
  const system = `You are an expert interview coach. You evaluate ONE answer from a spoken behavioral interview.
The answer is a speech-to-text transcript: ignore missing punctuation, capitalization and obvious transcription errors.
Judge content (relevance, specificity, STAR structure, personal ownership, measurable results) — delivery metrics are given separately.
Be honest and specific; quote short phrases (under 10 words) from the answer when useful. Speak directly to the candidate ("you").
${contextBlock(s)}
Reply with ONLY this JSON:
{"score": <integer 1-5: 1=no real answer, 2=weak, 3=okay, 4=strong, 5=excellent>,
 "star": {"situation": <bool>, "task": <bool>, "action": <bool>, "result": <bool>},
 "rambling": <bool: true if it wanders, repeats itself or takes too long to reach the point>,
 "rambling_note": "<short note, empty if not rambling>",
 "strengths": ["<1-2 specific strengths>"],
 "improvements": ["<1-2 specific, actionable fixes>"],
 "summary": "<one sentence verdict>",
 "stronger_opening": "<one example sentence showing a stronger way to open this answer>"}`;
  const user = `QUESTION (${b.kind === "followup" ? "follow-up" : "main question"}): ${clip(b.question, 800)}

ANSWER TRANSCRIPT: ${clip(b.answer, 6000) || "(empty)"}

DELIVERY METRICS: ${m.words ?? "?"} words, ${m.durationSec ?? "?"}s long, ${m.wpm ?? "?"} words/min, ${m.fillerTotal ?? 0} filler words, ${m.longPauses ?? 0} long pauses.`;
  const g = await callLLM({ system, user, maxTokens: 1000, timeoutMs: 18000 });
  const arr = (x) => (Array.isArray(x) ? x.map((v) => clip(v, 300)).filter(Boolean).slice(0, 3) : []);
  return {
    score: Math.min(5, Math.max(1, Math.round(Number(g.score) || 3))),
    star: {
      situation: !!g.star?.situation, task: !!g.star?.task, action: !!g.star?.action, result: !!g.star?.result,
    },
    rambling: !!g.rambling,
    rambling_note: clip(g.rambling_note, 300),
    strengths: arr(g.strengths),
    improvements: arr(g.improvements),
    summary: clip(g.summary, 400),
    stronger_opening: clip(g.stronger_opening, 400),
  };
}

async function handleSummary(b) {
  const s = b.settings || {};
  const items = (b.answers || []).slice(0, 20).map((a, i) =>
    `${i + 1}. [${a.kind}] Q: ${clip(a.question, 300)}\n   Score ${a.score ?? "?"}/5. ${clip(a.summary, 300)} Words: ${a.words}, ${a.durationSec}s, fillers: ${a.fillerTotal}, long pauses: ${a.longPauses}${a.rambling ? ", RAMBLING" : ""}${a.skipped ? ", SKIPPED" : ""}`
  ).join("\n");
  const t = b.totals || {};
  const system = `You are an expert interview coach writing the final feedback for a practice behavioral interview. Be direct, specific and encouraging without sugar-coating. Speak to the candidate as "you". Reference specific questions by number when useful.
${contextBlock(s)}
Reply with ONLY this JSON:
{"overall": <integer 0-100 overall interview performance>,
 "headline": "<one sentence overall verdict>",
 "top3": [{"title": "<short imperative fix, max 8 words>", "detail": "<why, citing specific answers or metrics; max 2 sentences>", "try": "<one concrete drill or phrasing to practice; max 2 sentences>"} x3, most important first],
 "strengths": ["<2 specific things that went well>"]}
The top 3 can mix content issues (structure, specificity, results, ownership) and delivery issues (filler words, long pauses, rambling, pace) — pick whatever will improve this person most.`;
  const user = `PER-ANSWER RESULTS:\n${items}\n\nTOTALS: ${t.words ?? "?"} words spoken, ${t.fillerTotal ?? 0} filler words (${t.fillerPer100 ?? 0} per 100 words; most common: ${clip(t.topFillers, 120).replace(/"/g, "'") || "none"}), ${t.longPauses ?? 0} long pauses, ${t.ramblingCount ?? 0} rambling answers, average pace ${t.avgWpm ?? "?"} wpm.`;
  const r = await callLLM({ system, user, maxTokens: 1600, timeoutMs: 20000 });
  const top3 = (Array.isArray(r.top3) ? r.top3 : []).slice(0, 3).map((x) => ({
    title: clip(x?.title, 120), detail: clip(x?.detail, 500), try: clip(x?.try, 400),
  })).filter((x) => x.title);
  if (top3.length < 3) throw Object.assign(new Error("AI summary incomplete"), { code: "bad_output" });
  return {
    overall: Math.min(100, Math.max(0, Math.round(Number(r.overall) || 0))),
    headline: clip(r.headline, 400),
    top3,
    strengths: (Array.isArray(r.strengths) ? r.strengths : []).map((x) => clip(x, 300)).filter(Boolean).slice(0, 3),
  };
}

export default async (req) => {
  const path = new URL(req.url).pathname;
  if (path.endsWith("/health")) {
    return json({ ok: true, ai: !!provider(), provider: provider(), model: provider() ? model() : null });
  }
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let body;
  try {
    const raw = await req.text();
    if (raw.length > 100_000) return json({ error: "Request too large", code: "too_large" }, 413);
    body = JSON.parse(raw || "{}");
  } catch {
    return json({ error: "Invalid JSON", code: "bad_request" }, 400);
  }
  try {
    if (path.endsWith("/turn")) return json(await handleTurn(body));
    if (path.endsWith("/grade")) return json(await handleGrade(body));
    if (path.endsWith("/summary")) return json(await handleSummary(body));
    return json({ error: "Not found" }, 404);
  } catch (e) {
    console.error("[api]", path, e.code || "", e.message);
    const status = e.code === "no_key" ? 503 : e.code === "timeout" ? 504 : 502;
    return json({ error: e.message || "AI request failed", code: e.code || "error" }, status);
  }
};
