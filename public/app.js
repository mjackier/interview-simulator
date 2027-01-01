/* Mock Interview Coach — front end
   Views: setup → interview → analyzing → report; plus history & help.
   Voice in: Web Speech API (SpeechRecognition). Voice out: speechSynthesis.
   AI: /api/turn, /api/grade, /api/summary (Netlify function). Falls back to an
   offline question bank + rule-based scoring if the AI is unavailable. */
(() => {
  "use strict";

  // ---------------------------------------------------------------- helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => performance.now();
  const fmtTime = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const wordsOf = (t) => (String(t).trim().match(/[A-Za-z0-9'’-]+/g) || []);
  const isAndroid = /Android/i.test(navigator.userAgent);

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };

  function toast(msg, isErr = false, ms = 3800) {
    const t = $("#toast");
    t.textContent = msg; t.className = "toast" + (isErr ? " err" : ""); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
  }
  function banner(msg, kind = "") {
    const b = $("#banner");
    if (!msg) { b.hidden = true; return; }
    b.className = "banner " + kind; b.innerHTML = msg; b.hidden = false;
  }
  function confirmDialog(title, text, okLabel = "OK", cancelLabel = "Cancel") {
    const d = $("#confirm-dialog");
    $("#confirm-title").textContent = title; $("#confirm-text").textContent = text;
    $("#confirm-ok").textContent = okLabel; $("#confirm-cancel").textContent = cancelLabel;
    if (typeof d.showModal !== "function") return Promise.resolve(window.confirm(`${title}\n\n${text}`));
    return new Promise((res) => {
      d.returnValue = "";
      d.addEventListener("close", () => res(d.returnValue === "ok"), { once: true });
      d.showModal();
    });
  }

  // ---------------------------------------------------------------- API
  const API = {
    ai: null, // null = unknown, true/false after health check
    async health() {
      try {
        const r = await fetchT("/api/health", {}, 5000);
        const j = await r.json();
        this.ai = !!j.ai;
      } catch { this.ai = false; }
      return this.ai;
    },
    async post(path, body, timeout = 12000) {
      const r = await fetchT(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, timeout);
      let j = {};
      try { j = await r.json(); } catch {}
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      return j;
    },
  };
  async function fetchT(url, opts = {}, ms = 10000) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms);
    try { return await fetch(url, { ...opts, signal: c.signal }); }
    catch (e) { throw new Error(e.name === "AbortError" ? "The server took too long to respond" : "Network error — check your connection"); }
    finally { clearTimeout(t); }
  }

  // ---------------------------------------------------------------- analysis (local)
  const FILLER_PATTERNS = [
    ["um", /\b(u+m+|u+h+m+)\b/gi],
    ["uh", /\b(u+h+|e+r+m+|e+r{2,})\b/gi],
    ["ah", /\b(a+h+)\b/gi],
    ["you know", /\byou know\b(?! (what|how|that|the|when|where|why|who|if|a|an|it|him|her|them)\b)/gi],
    ["I mean", /\bi mean\b(?! (it|that|the)\b)/gi],
    ["sort of", /\bsort of\b/gi],
    ["kind of", /\bkind of\b(?! (a|an|the|person|thing|project|work|role|problem)\b)/gi],
    ["basically", /\bbasically\b/gi],
    ["literally", /\bliterally\b/gi],
    ["actually", /\bactually\b/gi],
    ["honestly", /\bhonestly\b/gi],
    ["so yeah", /\bso yeah\b/gi],
    ["and stuff", /\band stuff\b/gi],
    ["or whatever", /\bor whatever\b/gi],
  ];
  const LIKE_OK_BEFORE = new Set(["i", "you", "we", "they", "would", "i'd", "we'd", "you'd", "they'd", "looks", "look", "looked", "looking", "feel", "feels", "felt", "seem", "seems", "seemed", "something", "anything", "nothing", "things", "don't", "didn't", "do", "did", "really", "also", "not", "sounds", "sounded", "he", "she", "people", "most", "what", "much"]);

  function findFillers(text) {
    const counts = {};
    const ranges = [];
    for (const [name, re] of FILLER_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) { counts[name] = (counts[name] || 0) + 1; ranges.push([m.index, m.index + m[0].length]); }
    }
    const likeRe = /\blike\b/gi;
    let m;
    while ((m = likeRe.exec(text))) {
      const before = text.slice(Math.max(0, m.index - 20), m.index).toLowerCase().match(/([a-z'’]+)\s*$/);
      const prev = before ? before[1].replace("’", "'") : "";
      if (!LIKE_OK_BEFORE.has(prev)) { counts.like = (counts.like || 0) + 1; ranges.push([m.index, m.index + 4]); }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return { counts, total, ranges };
  }

  function highlightFillers(text) {
    const { ranges } = findFillers(text);
    let out = "", i = 0;
    for (const [s, e] of ranges) {
      if (s < i) continue;
      out += esc(text.slice(i, s)) + "<mark>" + esc(text.slice(s, e)) + "</mark>";
      i = e;
    }
    return out + esc(text.slice(i));
  }

  const PAUSE_MS = 3000;
  function computeMetrics(text, timing, mode) {
    const words = wordsOf(text).length;
    const f = findFillers(text);
    const durationSec = Math.round((timing.end - timing.start) / 1000);
    let speakingSec = durationSec, thinkSec = null, wpm = null;
    if (mode === "voice" && timing.firstSpeech) {
      thinkSec = Math.round((timing.firstSpeech - timing.start) / 100) / 10;
      speakingSec = Math.max(1, Math.round(((timing.lastSpeech || timing.end) - timing.firstSpeech) / 1000));
      wpm = words > 5 ? Math.round(words / (speakingSec / 60)) : null;
    }
    const pauses = mode === "voice" ? timing.pauses.map((p) => Math.round(p / 100) / 10) : [];
    return {
      words, durationSec, speakingSec, thinkSec, wpm,
      fillers: f.counts, fillerTotal: f.total,
      fillerPer100: words ? Math.round((f.total / words) * 1000) / 10 : 0,
      longPauses: pauses.length, longestPause: pauses.length ? Math.max(...pauses) : 0, pauses,
      tooLong: words > 320 || speakingSec > 150,
      tooShort: words < 40,
      mode,
    };
  }

  // ---------------------------------------------------------------- offline fallback
  const BANK = {
    general: [
      "Tell me about a time you had to learn something new quickly to get a job done.",
      "Describe a time you went above and beyond what was expected of you.",
      "Tell me about a goal you set for yourself and how you achieved it.",
      "Tell me about a time you had to adapt to a big change at work or school.",
    ],
    "Teamwork": ["Tell me about a time you worked on a team where someone wasn't pulling their weight. What did you do?", "Describe a successful team project you were part of. What was your specific contribution?"],
    "Leadership": ["Tell me about a time you took the lead on something without being asked.", "Describe a time you had to motivate others who weren't excited about the work."],
    "Conflict": ["Tell me about a time you disagreed with a coworker or manager. How did you handle it?", "Describe a situation where you had to deal with a difficult person."],
    "Failure and learning": ["Tell me about a time you failed or made a mistake. What did you learn?", "Describe a time you received critical feedback. How did you respond?"],
    "Problem solving": ["Tell me about the hardest problem you've solved recently. Walk me through how you approached it.", "Describe a time you had to make a decision without all the information you wanted."],
    "Time management and pressure": ["Tell me about a time you had several deadlines at once. How did you prioritize?", "Describe a time you worked under serious pressure. How did it turn out?"],
    "Communication": ["Tell me about a time you had to explain something complicated to someone without your background.", "Describe a time a miscommunication caused a problem. What did you do about it?"],
  };
  const Offline = {
    pickQuestion(session) {
      const asked = new Set(session.turns.filter((t) => t.role === "interviewer").map((t) => t.question || t.text));
      const focus = session.settings.focus.length ? session.settings.focus : Object.keys(BANK).filter((k) => k !== "general");
      const pools = [...focus.map((f) => BANK[f] || []), BANK.general];
      const order = session.mainAsked % pools.length;
      const flat = [...pools.slice(order), ...pools.slice(0, order)].flat();
      return flat.find((q) => !asked.has(q)) || Object.values(BANK).flat().find((q) => !asked.has(q)) || "Tell me about another accomplishment you're proud of.";
    },
    followup(answer) {
      const t = answer.toLowerCase();
      const w = wordsOf(answer).length;
      if (w < 25) return "Could you walk me through a specific example, step by step, so I understand the situation?";
      const iCount = (t.match(/\b(i|i'm|i've|my|me)\b/g) || []).length;
      const weCount = (t.match(/\b(we|we're|our|us)\b/g) || []).length;
      if (weCount > iCount * 1.5) return "You mentioned what the team did. What did you personally do?";
      if (!/(result|outcome|ended up|in the end|percent|%|\d|increase|decrease|saved|improv|learn|grade|feedback|launched|finished|won)/.test(t))
        return "How did it turn out? What was the result, and how did you know it worked?";
      return null;
    },
    intro(s, name) {
      return `Hi, I'm ${name}. Thanks for coming in${s.role ? ` to talk about the ${s.role} role` : ""}. Let's get started.`;
    },
    grade(a) {
      const t = (a.text || "").toLowerCase();
      const m = a.metrics;
      const star = {
        situation: /(when i was|at my|in my|last (year|summer|semester)|there was|we had|the situation|working (at|on)|during)/.test(t),
        task: /(i (had|needed|was responsible|was asked|was supposed)|my (job|role|task|goal)|the goal|responsible for|had to)/.test(t),
        action: /(i (decided|started|created|built|talked|organized|reached|set up|wrote|led|proposed|scheduled|made|went|asked|changed|figured|worked))/.test(t),
        result: /(result|outcome|ended up|in the end|as a result|percent|%|increase|decrease|saved|improv|learned|got an? |launched|finished|won)/.test(t),
      };
      const starN = Object.values(star).filter(Boolean).length;
      let score = 1 + starN;
      if (m.words < 40) score = Math.min(score, 2);
      if (m.tooLong) score -= 1;
      score = Math.max(1, Math.min(5, score));
      const missing = Object.entries(star).filter(([, v]) => !v).map(([k]) => k);
      const improvements = [];
      if (missing.includes("result")) improvements.push("End with a concrete result: what changed, ideally with a number.");
      if (missing.includes("action")) improvements.push("Spend more time on the specific actions *you* took, using “I” statements.");
      if (missing.includes("situation")) improvements.push("Open with one or two sentences of context: where you were and what was going on.");
      if (m.tooLong) improvements.push("Tighten this answer to about 1–2 minutes by cutting background detail.");
      if (m.words < 40) improvements.push("Give a fuller example; this answer was too short to show your skills.");
      return {
        score, star, rambling: m.tooLong, rambling_note: m.tooLong ? "This answer ran long." : "",
        strengths: starN >= 3 ? ["Your answer followed a clear story structure."] : m.words >= 60 ? ["You gave a real example rather than speaking in generalities."] : [],
        improvements: improvements.slice(0, 2),
        summary: score >= 4 ? "A solid, well-structured answer." : score === 3 ? "A reasonable answer that's missing a piece of the STAR structure." : "This answer needs a clearer, more specific example.",
        stronger_opening: "",
        offline: true,
      };
    },
  };

  // ---------------------------------------------------------------- TTS
  const TTS = {
    supported: "speechSynthesis" in window,
    muted: store.get("ais.muted", false),
    voice: null,
    gender: "f",
    token: 0,
    // Best-sounding voices first. Lists cover Chrome/Edge on Windows & Mac, Safari, Android.
    MALE: [/Microsoft (Andrew|Guy|Christopher|Eric|Brian|Davis|Roger|Steffan).*(Online|Natural)/i, /Google UK English Male/i, /Microsoft (David|Mark|George|Ryan)/i, /\b(Daniel|Alex|Aaron|Fred|Tom|Arthur|Rishi|Oliver|Evan|Nathan|Reed|Rocko|Eddy)\b/i, /\bmale\b/i],
    FEMALE: [/Microsoft (Aria|Jenny|Ava|Emma|Michelle|Ana|Sonia|Libby).*(Online|Natural)/i, /Google US English/i, /Google UK English Female/i, /Samantha/i, /Microsoft (Zira|Hazel|Susan|Heera)/i, /\b(Karen|Victoria|Moira|Tessa|Fiona|Allison|Ava|Susan|Serena|Kate|Flo|Shelley|Sandy)\b/i, /\bfemale\b/i],
    english() { return this.supported ? speechSynthesis.getVoices().filter((v) => /^en(-|_|$)/i.test(v.lang)) : []; },
    findVoice(gender) {
      const vs = this.english();
      const list = gender === "m" ? this.MALE : this.FEMALE;
      const other = gender === "m" ? this.FEMALE : this.MALE;
      for (const p of list) {
        const v = vs.find((x) => p.test(x.name) && !(gender === "m" && /female/i.test(x.name)) && !other.slice(0, 2).some((o) => o.test(x.name)));
        if (v) return v;
      }
      return null;
    },
    hasGender(gender) { return !!this.findVoice(gender); },
    pickVoice(gender = this.gender) {
      if (!this.supported) return;
      this.gender = gender;
      this.voice = this.findVoice(gender) || this.english().find((v) => /en-US/i.test(v.lang)) || this.english()[0] || null;
    },
    unlock() { // iOS needs speech to start from a user gesture once
      if (!this.supported) return;
      try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch {}
    },
    stop() { this.token++; if (this.supported) try { speechSynthesis.cancel(); } catch {} },
    async speak(text) {
      if (!this.supported || this.muted || !text) return;
      this.stop();
      const my = this.token;
      if (!this.voice) this.pickVoice();
      const chunks = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
      for (const c of chunks) {
        if (my !== this.token || this.muted) return;
        await new Promise((res) => {
          const u = new SpeechSynthesisUtterance(c.trim());
          if (this.voice) try { u.voice = this.voice; } catch {}
          u.rate = 1; u.pitch = 1;
          const guard = setTimeout(res, 1500 + wordsOf(c).length * 600); // Chrome sometimes never fires onend
          u.onend = u.onerror = () => { clearTimeout(guard); res(); };
          try { speechSynthesis.speak(u); } catch { clearTimeout(guard); res(); }
        });
      }
    },
  };
  if (TTS.supported) { TTS.pickVoice(); speechSynthesis.onvoiceschanged = () => TTS.pickVoice(TTS.gender); }

  // ---------------------------------------------------------------- Speech recognition
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const STT = {
    supported: !!SR,
    rec: null, active: false, finalText: "", interim: "",
    timing: null, onUpdate: null, onFatal: null,
    local: false, localState: "unknown", heardSound: false,
    // Chrome/Edge 139+ can transcribe on the device: much faster, and audio never leaves the computer.
    async prepareLocal(installIfNeeded = false) {
      try {
        if (!SR || typeof SR.available !== "function" || !("processLocally" in SR.prototype)) { this.localState = "unsupported"; return false; }
        const opts = { langs: ["en-US"], processLocally: true };
        let st = await SR.available(opts);
        if ((st === "downloadable" || st === "downloading") && installIfNeeded && typeof SR.install === "function") {
          this.localState = "downloading";
          SR.install(opts).then((ok) => { if (ok) { this.local = true; this.localState = "available"; } }).catch(() => {});
          return false;
        }
        this.localState = st;
        this.local = st === "available";
        return this.local;
      } catch { this.localState = "unsupported"; this.local = false; return false; }
    },
    start(onUpdate, onFatal) {
      this.finalText = ""; this.interim = ""; this.active = true;
      this.onUpdate = onUpdate; this.onFatal = onFatal;
      const t0 = now();
      this.timing = { start: t0, firstSpeech: null, lastSpeech: null, lastEvent: null, pauses: [], end: null };
      this.heardSound = false;
      this._spawn();
    },
    _spawn() {
      if (!this.active) return;
      const rec = new SR();
      this.rec = rec;
      rec.lang = "en-US";
      rec.continuous = !isAndroid; // Android Chrome duplicates words in continuous mode
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      const usedLocal = this.local;
      if (usedLocal) try { rec.processLocally = true; } catch {}
      rec.onspeechstart = () => { this.heardSound = true; };
      let sessionFinal = "";
      rec.onresult = (e) => {
        const t = now(), tm = this.timing;
        if (tm.lastEvent && tm.firstSpeech && t - tm.lastEvent > PAUSE_MS) tm.pauses.push(t - tm.lastEvent);
        if (!tm.firstSpeech) tm.firstSpeech = t;
        tm.lastEvent = t; tm.lastSpeech = t;
        let interim = "";
        sessionFinal = "";
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) sessionFinal += r[0].transcript + " ";
          else interim += r[0].transcript;
        }
        rec._final = sessionFinal;
        this.interim = interim;
        this.onUpdate?.(this.text(rec), interim);
      };
      rec.onerror = (e) => {
        if (e.error === "no-speech" || e.error === "aborted") return;
        if (usedLocal && this.active) { // on-device engine failed: fall back to cloud recognition silently
          console.warn("On-device speech failed (" + e.error + "), falling back to cloud");
          this.local = false; this.localState = "failed";
          return; // onend will respawn without processLocally
        }
        const msgs = {
          "not-allowed": "Microphone access is blocked. Allow the microphone (click the lock icon in the address bar), or switch to typing.",
          "service-not-allowed": "Speech recognition isn't allowed in this browser. Try Chrome or Edge, or switch to typing.",
          "audio-capture": "No microphone was found. Plug one in, or switch to typing.",
          network: "Speech recognition needs an internet connection and couldn't reach its service. Check your connection, or switch to typing.",
          "language-not-supported": "Your browser's speech recognition doesn't support English here. Switch to typing.",
        };
        if (msgs[e.error]) { this.active = false; this.onFatal?.(msgs[e.error], e.error); }
      };
      rec.onend = () => {
        this.finalText += rec._final || "";
        rec._final = "";
        if (this.active) setTimeout(() => this._spawn(), 120); // keep listening through browser auto-stops
      };
      try { rec.start(); } catch (err) { setTimeout(() => this.active && this._spawn(), 300); }
    },
    text(rec = this.rec) { return (this.finalText + (rec?._final || "")).replace(/\s+/g, " ").trim(); },
    // Stop listening, then WAIT for the recognizer to deliver the last words.
    // (Cloud recognition can lag several seconds behind your voice.)
    async stop() {
      if (!this.rec) return this.finalText.trim();
      this.active = false;
      const rec = this.rec;
      this.timing.end = now();
      let ended = false;
      await new Promise((res) => {
        const maxWait = setTimeout(res, 10000);
        const prev = rec.onend;
        rec.onend = () => { ended = true; clearTimeout(maxWait); prev?.(); res(); };
        try { rec.stop(); } catch { clearTimeout(maxWait); res(); }
      });
      // If the recognizer never ended, still keep everything it already finalised.
      let txt = ended ? this.text(null) : this.text(rec);
      // Include any trailing interim words that never finalised
      if (this.interim && !txt.endsWith(this.interim.trim())) txt = (txt + " " + this.interim).trim();
      if (!ended) try { rec.abort(); } catch {}
      this.rec = null; this.interim = "";
      return txt.replace(/\s+/g, " ").trim();
    },
    abort() { this.active = false; try { this.rec?.abort(); } catch {} this.rec = null; },
  };

  // ---------------------------------------------------------------- app state
  // Each style has a preferred interviewer; if the device has no voice of that gender,
  // we use the other name so the name always matches the voice you hear.
  const INTERVIEWERS = {
    friendly: [{ name: "Maya", g: "f" }, { name: "Marcus", g: "m" }],
    neutral: [{ name: "Daniel", g: "m" }, { name: "Dana", g: "f" }],
    tough: [{ name: "Victoria", g: "f" }, { name: "Victor", g: "m" }],
  };
  function chooseInterviewer(style) {
    const opts = INTERVIEWERS[style] || INTERVIEWERS.neutral;
    const pick = !TTS.supported || TTS.hasGender(opts[0].g) || !TTS.hasGender(opts[1].g) ? opts[0] : opts[1];
    TTS.pickVoice(pick.g);
    return pick.name;
  }
  let session = null;     // current interview
  let busy = false;       // prevents double actions
  let timerInt = null;

  // ---------------------------------------------------------------- routing
  const VIEWS = ["setup", "interview", "analyzing", "report", "history", "help"];
  function show(view) {
    for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
    $$(".nav a").forEach((a) => { if (a.dataset.nav === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    window.scrollTo(0, 0);
  }
  async function route() {
    const h = location.hash.replace(/^#\/?/, "");
    if (session && !session.done && h !== "interview") {
      const leave = await confirmDialog("Leave the interview?", "Your interview is still in progress. If you leave now it will be ended and you'll get feedback on what you've answered so far.", "End & get feedback", "Keep going");
      if (!leave) { history.replaceState(null, "", "#/interview"); return; }
      return finishInterview(true);
    }
    if (h === "interview") { if (!session || session.done) return go(""); return show("interview"); }
    if (h.startsWith("report/")) {
      const r = getHistory().find((x) => x.id === h.slice(7));
      if (!r) { toast("That report wasn't found in this browser.", true); return go("history"); }
      renderReport(r); return show("report");
    }
    if (h === "history") { renderHistory(); return show("history"); }
    if (h === "help") return show("help");
    show("setup");
  }
  function go(path) { if (location.hash === "#/" + path) route(); else location.hash = "#/" + path; }

  // ---------------------------------------------------------------- setup
  function readSettings() {
    const f = $("#setup-form");
    return {
      role: f.role.value.trim().slice(0, 100),
      length: Number(f.querySelector("input[name=length]:checked")?.value || 5),
      level: f.level.value,
      style: f.style.value,
      focus: $$("input[name=focus]:checked", f).map((x) => x.value),
      jd: f.jd.value.trim().slice(0, 4000),
      mode: STT.supported ? (f.querySelector("input[name=mode]:checked")?.value || "voice") : "text",
    };
  }
  function restoreSettings() {
    const s = store.get("ais.settings", null);
    const f = $("#setup-form");
    if (s) {
      f.role.value = s.role || "";
      const len = f.querySelector(`input[name=length][value="${s.length}"]`); if (len) len.checked = true;
      f.level.value = s.level || "";
      f.style.value = s.style || "neutral";
      $$("input[name=focus]", f).forEach((x) => (x.checked = (s.focus || []).includes(x.value)));
      f.jd.value = s.jd || "";
      const md = f.querySelector(`input[name=mode][value="${s.mode}"]`); if (md) md.checked = true;
      if (s.level || s.jd || (s.focus || []).length || (s.style && s.style !== "neutral")) $(".more").open = true;
    }
    if (!STT.supported) {
      const voice = f.querySelector("input[name=mode][value=voice]");
      voice.disabled = true; f.querySelector("input[name=mode][value=text]").checked = true;
      $("#mode-hint").innerHTML = "Your browser doesn't support voice input (Firefox, for example). You can type your answers here, or open this site in <b>Chrome, Edge or Safari</b> to speak them.";
      $("#btn-test-mic").hidden = true;
    } else {
      $("#mode-hint").textContent = "You'll speak your answers; the interviewer reads questions aloud.";
    }
    if (!TTS.supported) $("#btn-test-voice").hidden = true;
    syncChips();
  }
  function syncChips() {
    const v = $("#role").value.trim().toLowerCase();
    $$("#role-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.role.toLowerCase() === v));
  }

  async function testMic() {
    const st = $("#check-status");
    const btn = $("#btn-test-mic");
    if (STT.active) return;
    btn.disabled = true;
    st.className = "check-status"; st.textContent = "🎙 Listening… say “Hello, I'm ready for my interview.”";
    let heard = "";
    let fatal = null;
    STT.start((t, i) => { heard = (t + " " + i).trim(); st.textContent = "🎙 Heard: “" + heard + "”"; }, (m) => { fatal = m; });
    for (let i = 0; i < 60 && !fatal && wordsOf(heard).length < 4; i++) await sleep(100);
    if (!fatal) for (let i = 0; i < 25 && !fatal && wordsOf(heard).length < 4; i++) await sleep(100);
    const txt = await STT.stop();
    heard = heard || txt;
    btn.disabled = false;
    if (fatal) { st.className = "check-status err"; st.textContent = "✕ " + fatal; }
    else if (wordsOf(heard).length) { st.className = "check-status ok"; st.textContent = `✓ Your microphone works. I heard: “${heard}”` + (STT.local ? " (fast on-device recognition)" : STT.localState === "downloading" ? " (downloading faster on-device recognition…)" : ""); }
    else { st.className = "check-status err"; st.textContent = "✕ I didn't hear anything. Check that the right microphone is selected and not muted, then try again."; }
  }

  // ---------------------------------------------------------------- interview flow
  async function startInterview(e) {
    e?.preventDefault();
    if (busy) return;
    const settings = readSettings();
    store.set("ais.settings", settings);
    TTS.unlock();
    if (API.ai === null) await API.health();
    const name = chooseInterviewer(settings.style);
    session = {
      id: uid(), startedAt: Date.now(), settings, name,
      offline: !API.ai, turns: [], answers: [], mainAsked: 0, followups: 0, flow: 0,
      current: null, done: false, mode: settings.mode,
    };
    $("#iv-name").textContent = name;
    $("#avatar-initial").textContent = name[0];
    $("#iv-role-label").textContent = settings.role ? `Interviewing you for ${settings.role}` : "Behavioral interview";
    setMode(session.mode);
    updateProgress();
    $("#question").innerHTML = "";
    setStatus("thinking", `${name} is joining…`);
    history.pushState(null, "", "#/interview");
    show("interview");
    if (session.offline) banner("AI service unavailable — running in <b>offline practice mode</b> (built-in questions and rule-based feedback).");
    const turn = await getTurn("opening");
    if (!session) return;
    await ask(turn.say, "main", turn.question);
  }

  function setMode(mode) {
    session && (session.mode = mode);
    $("#voice-ui").hidden = mode !== "voice";
    $("#text-ui").hidden = mode !== "text";
    $("#btn-switch-text").hidden = mode !== "voice";
    $("#btn-switch-voice").hidden = !STT.supported;
  }

  function setStatus(state, label) {
    const p = $("#status-pill");
    p.dataset.state = state; p.textContent = label;
    $("#avatar").dataset.state = state === "speaking" ? "speaking" : state === "thinking" ? "thinking" : "idle";
  }

  function updateProgress() {
    const s = session;
    const n = Math.max(1, s.mainAsked);
    $("#iv-progress-label").textContent = s.current?.kind === "followup" ? `Question ${n} of ${s.settings.length} · follow-up` : `Question ${n} of ${s.settings.length}`;
    $("#iv-progress-fill").style.width = `${Math.min(100, (Math.max(0, s.mainAsked - 0.5) / s.settings.length) * 100)}%`;
  }

  // Ask the AI (or offline engine) for the next interviewer turn.
  async function getTurn(phase) {
    const s = session;
    const maxFollow = s.settings.style === "tough" ? 2 : 1;
    const allowFollowup = phase === "after_answer" && s.followups < maxFollow && !s.answers.at(-1)?.skipped;
    const canNext = s.mainAsked < s.settings.length;
    if (!s.offline) {
      try {
        const r = await API.post("/api/turn", {
          phase, settings: s.settings, interviewerName: s.name, turns: s.turns,
          allowFollowup, canNext, mainAsked: s.mainAsked, mainTotal: s.settings.length,
        }, 15000);
        if (r && r.say) return r;
      } catch (err) {
        console.warn("AI turn failed, using offline mode:", err.message);
        s.offline = true;
        banner("The AI interviewer stopped responding, so we switched to <b>offline practice mode</b>. Your interview continues with built-in questions.");
      }
    }
    // offline engine
    if (phase === "opening") { const q = Offline.pickQuestion(s); return { kind: "next", say: Offline.intro(s.settings, s.name) + " " + q, question: q }; }
    if (phase === "closing") return { kind: "close", say: "That's all the questions I have. Thanks for your time today — your feedback report is ready." };
    const last = s.answers.at(-1);
    if (allowFollowup) { const f = Offline.followup(last?.text || ""); if (f) return { kind: "followup", say: f, question: f }; }
    if (canNext) { const q = Offline.pickQuestion(s); return { kind: "next", say: ["Thanks.", "Okay, got it.", "Alright.", "Thank you for that."][s.mainAsked % 4] + " " + q, question: q }; }
    return { kind: "close", say: "That's all the questions I have. Thanks for your time today — your feedback report is ready." };
  }

  async function ask(text, kind, question) {
    const s = session;
    if (!s) return;
    if (kind === "main") { s.mainAsked++; s.followups = 0; } else s.followups++;
    const flow = ++s.flow;
    busy = false;
    s.current = { text, question: question || text, kind, mainIndex: s.mainAsked };
    s.textStart = now(); // replaced once the question has been read out
    s.turns.push({ role: "interviewer", text, kind, question: question || text });
    updateProgress();
    $("#question").innerHTML = (kind === "followup" ? '<span class="tag">Follow-up</span>' : "") + esc(text);
    resetAnswerUI();
    setStatus("speaking", `${s.name} is speaking…`);
    $("#btn-repeat").disabled = $("#btn-skip").disabled = false;
    await TTS.speak(text);
    if (session !== s || s.flow !== flow || s.done) return;
    readyToAnswer();
  }

  function resetAnswerUI() {
    $("#live-transcript").innerHTML = '<span class="placeholder">Your words will appear here as you speak.</span>';
    $("#text-answer").value = "";
    $("#btn-submit-text").disabled = true;
    $("#btn-mic").disabled = true; $("#btn-done").disabled = true;
    $("#btn-mic").classList.remove("recording"); $("#btn-mic-label").textContent = "Start answering";
    $("#timer").textContent = "0:00"; $("#timer").classList.remove("warn");
    clearInterval(timerInt);
  }

  function readyToAnswer() {
    const s = session;
    if (s.mode === "voice") {
      setStatus("ready", "Your turn");
      $("#btn-mic").disabled = false;
      startListening(); // auto-start the mic, like a real conversation
    } else {
      setStatus("ready", "Your turn — type your answer");
      s.textStart = now();
      startTimer(s.textStart);
      setTimeout(() => $("#text-answer").focus({ preventScroll: true }), 50);
    }
  }

  function startTimer(t0) {
    clearInterval(timerInt);
    timerInt = setInterval(() => {
      const sec = (now() - t0) / 1000;
      const el = $("#timer");
      el.textContent = fmtTime(sec);
      el.classList.toggle("warn", sec > 150);
    }, 250);
  }

  function startListening() {
    if (STT.active || !session) return;
    setStatus("listening", "Listening… press Done when you finish");
    $("#btn-mic").classList.add("recording"); $("#btn-mic-label").textContent = "Listening…";
    $("#btn-mic").disabled = true;
    $("#btn-done").disabled = false;
    STT.start(
      (final, interim) => {
        const box = $("#live-transcript");
        box.innerHTML = esc(final) + (interim ? ` <span class="interim">${esc(interim)}</span>` : "") || '<span class="placeholder">Listening…</span>';
        box.scrollTop = box.scrollHeight;
      },
      (msg) => {
        // fatal mic error → keep the session going via typing
        clearInterval(timerInt);
        toast(msg, true, 7000);
        $("#btn-mic").classList.remove("recording"); $("#btn-mic-label").textContent = "Try mic again"; $("#btn-mic").disabled = false;
        $("#btn-done").disabled = true;
        setStatus("ready", "Microphone problem — try again or type");
      }
    );
    startTimer(STT.timing.start);
  }

  async function finishVoiceAnswer() {
    if (busy || !session || !STT.active) return;
    busy = true;
    $("#btn-done").disabled = true;
    clearInterval(timerInt);
    const timing = STT.timing;
    $("#btn-mic").classList.remove("recording"); $("#btn-mic-label").textContent = "Finishing…";
    setStatus("thinking", "Finishing your transcript…");
    const heard = STT.heardSound;
    const text = await STT.stop();
    if (!wordsOf(text).length) {
      busy = false;
      const again = await confirmDialog("No answer heard",
        heard ? "Your microphone picked up sound, but the speech service didn't send back any words. Your connection may be slow. You can try again, or switch to typing with the link under the answer box."
              : "I didn't catch anything. Check that your microphone isn't muted, then try again, or skip this question.",
        "Try again", "Skip question");
      if (again) { $("#btn-mic").disabled = false; startListening(); } else skipQuestion(true);
      return;
    }
    await recordAnswer(text, timing, "voice");
    busy = false;
  }

  async function submitTextAnswer() {
    if (busy || !session) return;
    const text = $("#text-answer").value.trim();
    if (!wordsOf(text).length) { toast("Type an answer first, or skip the question."); return; }
    busy = true;
    clearInterval(timerInt);
    session.flow++; TTS.stop(); // answered before the question was fully read out
    $("#text-answer").value = ""; $("#btn-submit-text").disabled = true; // one answer per question
    const t = now();
    await recordAnswer(text, { start: session.textStart || t, end: t, pauses: [] }, "text");
    busy = false;
  }

  async function recordAnswer(text, timing, mode) {
    const s = session;
    const q = s.current;
    const metrics = computeMetrics(text, timing, mode);
    const a = { id: uid(), question: q.question, kind: q.kind, mainIndex: q.mainIndex, text, metrics, skipped: false, grade: null };
    s.answers.push(a);
    s.turns.push({ role: "candidate", text });
    gradeInBackground(a);
    $("#live-transcript").innerHTML = esc(text);
    $("#btn-repeat").disabled = $("#btn-skip").disabled = true;
    nextTurn().catch((err) => { console.error(err); toast("Something went wrong loading the next question. Ending the interview so you get your feedback.", true, 6000); finishInterview(true); });
  }

  async function nextTurn() {
    const s = session;
    setStatus("thinking", `${s.name} is thinking…`);
    const canNext = s.mainAsked < s.settings.length;
    const maxFollow = s.settings.style === "tough" ? 2 : 1;
    const allowFollowup = s.followups < maxFollow && !s.answers.at(-1)?.skipped;
    if (!canNext && !allowFollowup) return closeInterview();
    const turn = await getTurn("after_answer");
    if (session !== s || s.done) return;
    if (turn.kind === "close") { s.turns.push({ role: "interviewer", text: turn.say, kind: "close" }); return closeInterview(turn.say); }
    await ask(turn.say, turn.kind === "followup" ? "followup" : "main", turn.question);
  }

  async function closeInterview(sayText) {
    const s = session;
    let text = sayText;
    if (!text) {
      const t = await getTurn("closing");
      text = t.say;
      s.turns.push({ role: "interviewer", text, kind: "close" });
    }
    $("#question").textContent = text;
    $("#btn-repeat").disabled = $("#btn-skip").disabled = true;
    setStatus("speaking", `${s.name} is wrapping up…`);
    $("#iv-progress-fill").style.width = "100%";
    s.flow++;
    await TTS.speak(text);
    if (session === s) finishInterview(false);
  }

  async function skipQuestion(confirmed = false) {
    if (busy || !session) return;
    if (!confirmed) {
      const ok = await confirmDialog("Skip this question?", "It will be marked as skipped in your report.", "Skip", "Cancel");
      if (!ok) return;
    }
    busy = true;
    const s = session;
    s.flow++;
    TTS.stop(); STT.abort(); clearInterval(timerInt);
    s.answers.push({ id: uid(), question: s.current.question, kind: s.current.kind, mainIndex: s.current.mainIndex, text: "", skipped: true, metrics: computeMetrics("", { start: 0, end: 0, pauses: [] }, s.mode), grade: null });
    s.turns.push({ role: "candidate", text: "(skipped the question)" });
    s.followups = 99; // never follow up on a skip
    $("#btn-repeat").disabled = $("#btn-skip").disabled = true;
    resetAnswerUI();
    if (s.mainAsked >= s.settings.length) { busy = false; return closeInterview(); }
    setStatus("thinking", `${s.name} is thinking…`);
    const turn = await getTurn("after_answer");
    busy = false;
    if (session !== s) return;
    await ask(turn.say, turn.kind === "followup" ? "followup" : "main", turn.question);
  }

  async function repeatQuestion() {
    const s = session;
    if (!s?.current || busy) return;
    const wasListening = STT.active;
    if (wasListening) { STT.abort(); clearInterval(timerInt); }
    const flow = ++s.flow;
    resetAnswerUI();
    setStatus("speaking", `${s.name} is repeating the question…`);
    if (TTS.muted || !TTS.supported) { toast("The interviewer is muted. The question is shown above."); }
    await TTS.speak(s.current.text);
    if (session === s && !s.done && s.flow === flow) readyToAnswer();
  }

  async function endEarly() {
    if (!session) return;
    const answered = session.answers.filter((a) => !a.skipped).length;
    const ok = await confirmDialog("End the interview?", answered ? `You'll get feedback on the ${answered} answer${answered > 1 ? "s" : ""} you've given so far.` : "You haven't answered any questions yet, so there won't be a report.", answered ? "End & get feedback" : "End interview", "Keep going");
    if (ok) finishInterview(true);
  }

  // ---------------------------------------------------------------- grading & report
  function gradeInBackground(a) {
    const s = session;
    if (a.skipped) return;
    const run = async () => {
      if (!s.offline) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const g = await API.post("/api/grade", { settings: s.settings, question: a.question, kind: a.kind, answer: a.text, metrics: a.metrics }, 20000);
            a.grade = g; return;
          } catch (err) { console.warn("grade failed", err.message); await sleep(800); }
        }
      }
      a.grade = Offline.grade(a);
    };
    a.gradePromise = run();
  }

  async function finishInterview(early) {
    const s = session;
    if (!s || s.done) return;
    s.done = true;
    TTS.stop(); STT.abort(); clearInterval(timerInt);
    banner("");
    const real = s.answers.filter((a) => !a.skipped);
    if (!real.length) {
      session = null;
      toast(early ? "Interview ended. Answer at least one question to get a report." : "No answers were recorded, so there's no report this time.");
      history.replaceState(null, "", "#/");
      return route();
    }
    history.replaceState(null, "", "#/");
    show("analyzing");
    const fill = $("#an-fill"), stat = $("#an-status");
    let done = 0;
    const total = real.length;
    stat.textContent = `Scoring your answers (0 of ${total})…`;
    fill.style.width = "5%";
    await Promise.all(real.map((a) => (a.gradePromise || Promise.resolve()).then(() => {
      done++; stat.textContent = `Scoring your answers (${done} of ${total})…`; fill.style.width = `${5 + (done / total) * 70}%`;
    })));
    real.forEach((a) => { if (!a.grade) a.grade = Offline.grade(a); });

    stat.textContent = "Picking your top 3 things to fix…";
    const totals = computeTotals(s.answers);
    let summary = null;
    if (!s.offline) {
      try {
        summary = await API.post("/api/summary", {
          settings: s.settings, totals,
          answers: s.answers.map((a) => ({
            kind: a.kind, question: a.question, skipped: a.skipped, score: a.grade?.score, summary: a.grade?.summary,
            words: a.metrics.words, durationSec: a.metrics.durationSec, fillerTotal: a.metrics.fillerTotal,
            longPauses: a.metrics.longPauses, rambling: !!(a.grade?.rambling || a.metrics.tooLong),
          })),
        }, 25000);
      } catch (err) { console.warn("summary failed", err.message); }
    }
    if (!summary) summary = localSummary(s.answers, totals);
    fill.style.width = "100%";

    const report = {
      id: s.id, date: s.startedAt, settings: s.settings, name: s.name, mode: s.mode,
      durationSec: Math.round((Date.now() - s.startedAt) / 1000),
      offline: s.offline || !!summary.offline, endedEarly: early,
      answers: s.answers.map(({ gradePromise, ...a }) => a),
      totals, summary,
    };
    saveReport(report);
    session = null;
    await sleep(250);
    location.hash = "#/report/" + report.id;
  }

  function computeTotals(answers) {
    const real = answers.filter((a) => !a.skipped);
    const sum = (f) => real.reduce((x, a) => x + (f(a) || 0), 0);
    const words = sum((a) => a.metrics.words);
    const fillerTotal = sum((a) => a.metrics.fillerTotal);
    const fillerCounts = {};
    real.forEach((a) => Object.entries(a.metrics.fillers).forEach(([k, v]) => (fillerCounts[k] = (fillerCounts[k] || 0) + v)));
    const top = Object.entries(fillerCounts).sort((a, b) => b[1] - a[1]);
    const wpms = real.map((a) => a.metrics.wpm).filter(Boolean);
    const thinks = real.map((a) => a.metrics.thinkSec).filter((x) => x != null);
    const scores = real.map((a) => a.grade?.score).filter(Boolean);
    return {
      answered: real.length, skipped: answers.length - real.length, words,
      fillerTotal, fillerPer100: words ? Math.round((fillerTotal / words) * 1000) / 10 : 0,
      fillerCounts, topFillers: top.slice(0, 3).map(([k, v]) => `"${k}" ×${v}`).join(", "),
      longPauses: sum((a) => a.metrics.longPauses),
      longestPause: Math.max(0, ...real.map((a) => a.metrics.longestPause || 0)),
      avgThink: thinks.length ? Math.round((thinks.reduce((a, b) => a + b, 0) / thinks.length) * 10) / 10 : null,
      ramblingCount: real.filter((a) => a.grade?.rambling || a.metrics.tooLong).length,
      avgWpm: wpms.length ? Math.round(wpms.reduce((a, b) => a + b, 0) / wpms.length) : null,
      avgScore: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
      avgSec: real.length ? Math.round(sum((a) => a.metrics.speakingSec) / real.length) : 0,
      voice: real.some((a) => a.metrics.mode === "voice"),
    };
  }

  function localSummary(answers, t) {
    const real = answers.filter((a) => !a.skipped);
    const fixes = [];
    const missingResult = real.filter((a) => a.grade && !a.grade.star.result).length;
    const missingAction = real.filter((a) => a.grade && !a.grade.star.action).length;
    if (missingResult) fixes.push({ w: missingResult * 2, title: "Finish every answer with a result", detail: `${missingResult} of ${real.length} answers didn't clearly say how things turned out. Interviewers remember outcomes.`, try: "End each story with “As a result…” and one concrete number or change." });
    if (t.fillerPer100 >= 3) fixes.push({ w: t.fillerPer100, title: "Cut the filler words", detail: `You used ${t.fillerTotal} filler words (${t.fillerPer100} per 100 words). Most common: ${t.topFillers}.`, try: "Practice replacing each filler with a one-second silent pause. Pauses sound confident; “um” doesn't." });
    if (t.ramblingCount) fixes.push({ w: t.ramblingCount * 2.5, title: "Get to the point faster", detail: `${t.ramblingCount} answer${t.ramblingCount > 1 ? "s" : ""} ran long or wandered.`, try: "Aim for 90 seconds: two sentences of context, then most of your time on your actions, then the result." });
    if (missingAction) fixes.push({ w: missingAction * 1.8, title: "Say what *you* did", detail: `${missingAction} answer${missingAction > 1 ? "s" : ""} didn't clearly describe your own actions.`, try: "Use “I” statements for the action part: “I set up…”, “I convinced…”, “I rewrote…”." });
    if (t.longPauses >= 3) fixes.push({ w: t.longPauses, title: "Reduce long mid-answer pauses", detail: `There were ${t.longPauses} pauses longer than 3 seconds (longest ${t.longestPause}s).`, try: "Prepare 5–6 go-to stories in advance so you aren't searching for details mid-answer." });
    const short = real.filter((a) => a.metrics.tooShort).length;
    if (short) fixes.push({ w: short * 2, title: "Give fuller examples", detail: `${short} answer${short > 1 ? "s were" : " was"} under 40 words, too short to show your skills.`, try: "Use the STAR outline: Situation, Task, Action, Result. Each part gets at least a sentence." });
    fixes.push({ w: 0.5, title: "Quantify your impact", detail: "Numbers make answers credible and memorable.", try: "Before your next interview, write one metric for each of your main stories (time saved, % improved, people helped)." });
    fixes.push({ w: 0.4, title: "Prepare a strong opening line", detail: "The first sentence of an answer sets the interviewer's expectations.", try: "Start with a one-line headline: “At my internship, I fixed a reporting process that was costing the team 5 hours a week.”" });
    const top3 = fixes.sort((a, b) => b.w - a.w).slice(0, 3).map(({ w, ...f }) => f);
    const overall = Math.round(Math.max(5, Math.min(100, (t.avgScore || 2) * 20 - Math.min(10, t.fillerPer100) - t.ramblingCount * 3 - (t.skipped * 4))));
    const strengths = [];
    if (t.fillerPer100 < 2) strengths.push("You kept filler words to a minimum.");
    if (t.avgWpm && t.avgWpm >= 110 && t.avgWpm <= 170) strengths.push(`Your speaking pace (${t.avgWpm} words per minute) was easy to follow.`);
    if (!t.ramblingCount && !real.some((a) => a.metrics.tooShort)) strengths.push("Your answers stayed a focused, reasonable length.");
    const best = real.slice().sort((a, b) => (b.grade?.score || 0) - (a.grade?.score || 0))[0];
    if (best?.grade?.score >= 4) strengths.push(`Your answer to “${best.question.slice(0, 70)}${best.question.length > 70 ? "…" : ""}” was your strongest.`);
    if (!strengths.length) strengths.push("You completed a full practice interview. That's the hardest part.");
    return {
      overall, top3, strengths: strengths.slice(0, 3), offline: true,
      headline: overall >= 75 ? "A strong interview. Polish the details below and you'll stand out." : overall >= 55 ? "A solid foundation, with a few habits holding you back." : "There's real room to grow. Focus on the three fixes below.",
    };
  }

  // history storage
  const getHistory = () => store.get("ais.history", []);
  function saveReport(r) {
    let h = getHistory().filter((x) => x.id !== r.id);
    h.unshift(r);
    h = h.slice(0, 25);
    while (!store.set("ais.history", h) && h.length > 1) h.pop(); // shrink if storage is full
  }

  // ---------------------------------------------------------------- rendering
  const scoreColor = (s5) => (s5 >= 4 ? "var(--good)" : s5 >= 3 ? "var(--warn)" : "var(--bad)");
  const scoreBg = (s5) => (s5 >= 4 ? "var(--good-soft)" : s5 >= 3 ? "var(--warn-soft)" : "var(--bad-soft)");
  const badge = (cls, txt) => `<span class="badge ${cls}">${txt}</span>`;

  function renderReport(r) {
    const t = r.totals, sm = r.summary, set = r.settings;
    const date = new Date(r.date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const ringColor = sm.overall >= 75 ? "var(--good)" : sm.overall >= 55 ? "var(--warn)" : "var(--bad)";

    const fillerBadge = t.fillerPer100 < 2 ? badge("good", "Great") : t.fillerPer100 < 5 ? badge("ok", "Watch it") : badge("bad", "Too many");
    const pauseBadge = !t.voice ? badge("ok", "Typed: n/a") : t.longPauses <= 1 ? badge("good", "Smooth") : t.longPauses <= 4 ? badge("ok", "Some") : badge("bad", "Frequent");
    const rambleBadge = t.ramblingCount === 0 ? badge("good", "Concise") : t.ramblingCount <= 1 ? badge("ok", "Mostly concise") : badge("bad", "Rambly");
    const qualBadge = t.avgScore >= 4 ? badge("good", "Strong") : t.avgScore >= 3 ? badge("ok", "Okay") : badge("bad", "Needs work");
    const paceBadge = !t.avgWpm ? "" : t.avgWpm < 100 ? badge("ok", "Slow") : t.avgWpm > 175 ? badge("ok", "Fast") : badge("good", "Good pace");

    const fillerChips = Object.entries(t.fillerCounts || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="mini">“${esc(k)}” ×${v}</span>`).join("");

    $("#report").innerHTML = `
      <div class="card">
        <div class="rp-head">
          <div class="score-ring" style="--p:${sm.overall};--ring:${ringColor}" role="img" aria-label="Overall score ${sm.overall} out of 100">
            <div><span><b>${sm.overall}</b><small>out of 100</small></span></div>
          </div>
          <div>
            <div class="rp-meta">${esc(date)} · ${set.role ? esc(set.role) : "General behavioral"} · ${t.answered} answer${t.answered === 1 ? "" : "s"}${t.skipped ? ` · ${t.skipped} skipped` : ""} · ${fmtTime(r.durationSec)} total</div>
            <h1 id="rp-title">Your interview feedback</h1>
            <p class="rp-headline">${esc(sm.headline)}</p>
            <div class="rp-actions">
              <button class="btn btn-primary" data-act="again">Practice again</button>
              <a class="btn btn-ghost" href="#/">Change setup</a>
              <button class="btn btn-ghost" data-act="print">Save as PDF</button>
              <button class="btn btn-ghost" data-act="copy">Copy summary</button>
            </div>
            ${r.offline ? `<div class="offline-note">This report was generated in offline mode (rule-based scoring), because the AI service wasn't available.</div>` : ""}
            ${r.endedEarly ? `<div class="offline-note" style="background:var(--accent-soft);color:#1e3a8a">You ended this interview early, so feedback covers only the questions you answered.</div>` : ""}
          </div>
        </div>
      </div>

      <h2 class="section-title">Top 3 things to fix</h2>
      <div class="fixes">
        ${sm.top3.map((f, i) => `
          <div class="fix">
            <div class="fix-num">${i + 1}</div>
            <div>
              <h3>${esc(f.title)}</h3>
              <p>${esc(f.detail)}</p>
              ${f.try ? `<p class="try"><b>Try this:</b> ${esc(f.try)}</p>` : ""}
            </div>
          </div>`).join("")}
      </div>

      <h2 class="section-title">At a glance</h2>
      <div class="metrics">
        <div class="metric"><div class="label">Answer quality</div><div class="value">${t.avgScore ?? "–"}<small style="font-size:15px;color:var(--muted)"> / 5</small></div><div class="sub">average across answers</div>${qualBadge}</div>
        <div class="metric"><div class="label">Filler words</div><div class="value">${t.fillerTotal}</div><div class="sub">${t.fillerPer100} per 100 words</div>${fillerBadge}</div>
        <div class="metric"><div class="label">Rambling</div><div class="value">${t.ramblingCount}<small style="font-size:15px;color:var(--muted)"> / ${t.answered}</small></div><div class="sub">answers ran long · avg ${fmtTime(t.avgSec)}</div>${rambleBadge}</div>
        <div class="metric"><div class="label">Long pauses (3s+)</div><div class="value">${t.voice ? t.longPauses : "–"}</div><div class="sub">${t.voice ? (t.longestPause ? `longest ${t.longestPause}s` : "none") + (t.avgThink != null ? ` · ${t.avgThink}s avg to start` : "") : "only measured when speaking"}</div>${pauseBadge}</div>
        <div class="metric"><div class="label">Pace</div><div class="value">${t.avgWpm ?? "–"}</div><div class="sub">${t.avgWpm ? "words per minute (aim 120–160)" : "only measured when speaking"}</div>${paceBadge}</div>
      </div>
      ${fillerChips ? `<div class="filler-list" aria-label="Filler words used">${fillerChips}</div>` : ""}

      ${sm.strengths?.length ? `<h2 class="section-title">What went well</h2><ul class="strengths">${sm.strengths.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}

      <h2 class="section-title">Question by question</h2>
      <p class="muted small" style="margin-top:-6px">Tap a question to see your transcript (filler words highlighted) and detailed feedback.</p>
      <div>${r.answers.map((a, i) => renderAnswer(a, i)).join("")}</div>
      ${t.voice ? `<p class="muted small">Note: speech recognition sometimes drops “um” and “uh”, so filler counts are a minimum. Pause times are estimates.</p>` : ""}
    `;

    $("#report").onclick = (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "again") { applySettings(r.settings); startInterview(); }
      if (act === "print") { $$(".qa").forEach((d) => (d.open = true)); window.print(); }
      if (act === "copy") copySummary(r);
    };
  }

  function renderAnswer(a, i) {
    const g = a.grade, m = a.metrics;
    const label = a.kind === "followup" ? `Q${a.mainIndex} · Follow-up` : `Question ${a.mainIndex}`;
    if (a.skipped) {
      return `<details class="qa"><summary><div class="qa-q"><small>${label}</small>${esc(a.question)}</div><span class="qa-score" style="background:#f0f1f4;color:#6b7588">Skipped</span></summary>
        <div class="qa-body"><p style="margin-top:14px" class="muted">You skipped this question. Try answering it next time; skipping in a real interview is rarely an option.</p></div></details>`;
    }
    const chips = [
      `<span class="mini">${m.words} words</span>`,
      `<span class="mini">${fmtTime(m.speakingSec)}</span>`,
      m.wpm ? `<span class="mini">${m.wpm} wpm</span>` : "",
      `<span class="mini ${m.fillerTotal >= 4 ? "warn" : ""}">${m.fillerTotal} filler${m.fillerTotal === 1 ? "" : "s"}</span>`,
      m.mode === "voice" ? `<span class="mini ${m.longPauses >= 2 ? "warn" : ""}">${m.longPauses} long pause${m.longPauses === 1 ? "" : "s"}${m.longestPause ? ` (max ${m.longestPause}s)` : ""}</span>` : "",
      m.thinkSec != null ? `<span class="mini ${m.thinkSec > 6 ? "warn" : ""}">${m.thinkSec}s to start</span>` : "",
      g?.rambling || m.tooLong ? `<span class="mini warn">Rambling</span>` : "",
    ].join("");
    const star = g ? ["situation", "task", "action", "result"].map((k) => `<span class="${g.star[k] ? "yes" : "no"}" title="${g.star[k] ? "Present" : "Missing"}">${k[0].toUpperCase() + k.slice(1)}</span>`).join("") : "";
    return `<details class="qa">
      <summary>
        <div class="qa-q"><small>${label}</small>${esc(a.question)}</div>
        <span class="qa-score" style="background:${scoreBg(g?.score)};color:${scoreColor(g?.score)}">${g?.score ?? "–"} / 5</span>
      </summary>
      <div class="qa-body">
        ${g?.summary ? `<p style="margin:14px 0 0"><b>${esc(g.summary)}</b></p>` : ""}
        <h4>Delivery</h4><div class="chips-row">${chips}</div>
        ${star ? `<h4>STAR structure</h4><div class="star">${star}</div>` : ""}
        ${g?.strengths?.length ? `<h4>Strengths</h4><ul>${g.strengths.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${g?.improvements?.length ? `<h4>To improve</h4><ul>${g.improvements.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${g?.rambling_note ? `<h4>Rambling</h4><p style="margin:0">${esc(g.rambling_note)}</p>` : ""}
        ${g?.stronger_opening ? `<h4>A stronger opening</h4><p class="opening">${esc(g.stronger_opening)}</p>` : ""}
        <h4>Your answer${m.mode === "voice" ? " (transcript)" : ""}</h4>
        <div class="qa-transcript">${highlightFillers(a.text)}</div>
      </div>
    </details>`;
  }

  function copySummary(r) {
    const t = r.totals, sm = r.summary;
    const lines = [
      `Mock interview, ${new Date(r.date).toLocaleDateString()}${r.settings.role ? ` (${r.settings.role})` : ""}`,
      `Overall: ${sm.overall}/100. ${sm.headline}`,
      ``, `Top 3 things to fix:`,
      ...sm.top3.map((f, i) => `${i + 1}. ${f.title}: ${f.detail}${f.try ? ` Try: ${f.try}` : ""}`),
      ``, `Answer quality ${t.avgScore ?? "-"}/5 · Filler words ${t.fillerTotal} (${t.fillerPer100}/100 words) · Rambling answers ${t.ramblingCount}/${t.answered} · Long pauses ${t.voice ? t.longPauses : "n/a"}`,
    ];
    const txt = lines.join("\n");
    (navigator.clipboard?.writeText(txt) || Promise.reject()).then(() => toast("Summary copied to clipboard."), () => {
      const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast("Summary copied to clipboard."); } catch { toast("Couldn't copy. Select the text manually.", true); }
      ta.remove();
    });
  }

  function applySettings(s) {
    store.set("ais.settings", s);
    restoreSettings();
  }

  function renderHistory() {
    const h = getHistory();
    const el = $("#history-list");
    if (!h.length) {
      el.innerHTML = `<div class="card empty"><h2>No practice sessions yet</h2><p class="muted">Finish an interview and your report will be saved here so you can track your progress.</p><a class="btn btn-primary" href="#/">Start your first interview</a></div>`;
      return;
    }
    const scores = h.slice(0, 10).map((r) => r.summary.overall).reverse();
    const trend = scores.length >= 2 ? scores[scores.length - 1] - scores[0] : null;
    el.innerHTML = `
      ${trend !== null ? `<div class="card trend"><b>${trend >= 0 ? "📈" : "📉"} ${trend >= 0 ? "+" : ""}${trend} points</b> <span class="muted">from your first to your latest of the last ${scores.length} sessions (${scores.join(" → ")})</span></div>` : ""}
      ${h.map((r) => `
        <div class="hist-item">
          <div class="hist-score" style="background:${r.summary.overall >= 75 ? "var(--good-soft)" : r.summary.overall >= 55 ? "var(--warn-soft)" : "var(--bad-soft)"};color:${r.summary.overall >= 75 ? "var(--good)" : r.summary.overall >= 55 ? "var(--warn)" : "var(--bad)"}">${r.summary.overall}</div>
          <div>
            <h3>${r.settings.role ? esc(r.settings.role) : "General behavioral interview"}</h3>
            <p>${esc(new Date(r.date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))} · ${r.totals.answered} answers · ${r.totals.fillerTotal} filler words</p>
          </div>
          <div class="hist-actions">
            <a class="btn btn-ghost btn-sm" href="#/report/${esc(r.id)}">View report</a>
            <button class="btn btn-ghost btn-sm btn-danger" data-del="${esc(r.id)}" aria-label="Delete this report">Delete</button>
          </div>
        </div>`).join("")}
      <p class="center"><button class="btn btn-link btn-danger" data-clear>Delete all history</button></p>`;
    el.onclick = async (e) => {
      const del = e.target.closest("[data-del]")?.dataset.del;
      if (del) {
        if (!(await confirmDialog("Delete this report?", "This can't be undone.", "Delete", "Cancel"))) return;
        store.set("ais.history", getHistory().filter((x) => x.id !== del)); renderHistory(); toast("Report deleted.");
      }
      if (e.target.closest("[data-clear]")) {
        if (!(await confirmDialog("Delete all history?", "Every saved report in this browser will be removed. This can't be undone.", "Delete all", "Cancel"))) return;
        store.set("ais.history", []); renderHistory(); toast("History cleared.");
      }
    };
  }

  // The AI Grader test account (signed in at /grader) has no microphone, so it gets the typing box.
  async function loadAccount() {
    let user = null;
    try { user = (await (await fetchT("/api/me", {}, 5000)).json()).user; } catch {}
    if (!user?.grader) return;
    const link = $("#account");
    link.textContent = `${user.name} · Sign out`;
    link.hidden = false;
    $("#setup-form input[name=mode][value=text]").checked = true;
    $("#mode-hint").textContent = "You're signed in as the test account, so you can type your answers instead of speaking.";
    if (session && !session.done && !STT.active) setMode("text");
  }

  // ---------------------------------------------------------------- wire up
  function init() {
    restoreSettings();
    $("#setup-form").addEventListener("submit", startInterview);
    $("#role").addEventListener("input", syncChips);
    $("#role-chips").addEventListener("click", (e) => {
      const c = e.target.closest(".chip"); if (!c) return;
      $("#role").value = $("#role").value === c.dataset.role ? "" : c.dataset.role; syncChips();
    });
    $("#btn-test-mic").addEventListener("click", () => { STT.prepareLocal(true); testMic(); });
    $("#btn-start").addEventListener("click", () => { if (readSettings().mode === "voice") STT.prepareLocal(true); });
    $("#btn-test-voice").addEventListener("click", async () => {
      const style = $("#style").value;
      const st = $("#check-status");
      st.className = "check-status"; st.textContent = "🔊 Playing…";
      const wasMuted = TTS.muted; TTS.muted = false;
      const who = chooseInterviewer(style);
      await TTS.speak(`Hi, I'm ${who}. I'll be your interviewer today.`);
      TTS.muted = wasMuted;
      st.className = "check-status ok"; st.textContent = "✓ If you didn't hear anything, check your volume. Questions are also shown on screen.";
    });

    $("#btn-mic").addEventListener("click", startListening);
    $("#btn-done").addEventListener("click", finishVoiceAnswer);
    $("#btn-submit-text").addEventListener("click", submitTextAnswer);
    $("#text-answer").addEventListener("input", (e) => ($("#btn-submit-text").disabled = !e.target.value.trim()));
    $("#text-answer").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitTextAnswer(); } });
    $("#btn-skip").addEventListener("click", () => skipQuestion(false));
    $("#btn-repeat").addEventListener("click", repeatQuestion);
    $("#btn-end").addEventListener("click", endEarly);
    $("#btn-switch-text").addEventListener("click", () => {
      if (!session) return;
      const partial = STT.active ? STT.text() : "";
      if (STT.active) { STT.abort(); }
      setMode("text");
      $("#text-answer").value = partial;
      $("#btn-submit-text").disabled = !partial;
      if (session.current && !busy) { session.textStart = now(); startTimer(session.textStart); setStatus("ready", "Your turn — type your answer"); }
      $("#text-answer").focus();
    });
    $("#btn-switch-voice").addEventListener("click", () => {
      if (!session) return;
      setMode("voice");
      clearInterval(timerInt);
      if (session.current && !busy && $("#status-pill").dataset.state === "ready") { $("#btn-mic").disabled = false; startListening(); }
    });
    const muteBtn = $("#btn-mute");
    const syncMute = () => { muteBtn.setAttribute("aria-pressed", TTS.muted); muteBtn.firstChild.textContent = TTS.muted ? "🔇" : "🔊"; muteBtn.title = TTS.muted ? "Unmute interviewer voice" : "Mute interviewer voice"; };
    syncMute();
    muteBtn.addEventListener("click", () => { TTS.muted = !TTS.muted; store.set("ais.muted", TTS.muted); if (TTS.muted) TTS.stop(); syncMute(); toast(TTS.muted ? "Interviewer muted. Questions still appear on screen." : "Interviewer voice on."); });
    if (!TTS.supported) muteBtn.hidden = true;

    document.addEventListener("keydown", (e) => {
      if ($("#view-interview").hidden || e.target.closest("input, textarea, select, button, [contenteditable]")) return;
      if ((e.code === "Space" || e.key === "Enter") && STT.active) { e.preventDefault(); finishVoiceAnswer(); }
    });
    window.addEventListener("beforeunload", (e) => { if (session && !session.done) { e.preventDefault(); e.returnValue = ""; } });
    window.addEventListener("hashchange", route);
    window.addEventListener("beforeprint", () => $$(".qa").forEach((d) => (d.open = true)));

    // On-device speech is only checked when someone chooses to speak: asking on page load crashes headless Chromium.
    API.health().then((ok) => { if (!ok) console.info("AI not configured — offline mode will be used."); });
    loadAccount();
    route();
  }
  init();
})();
