# Mock Interview Coach: AI Interview Simulator (MCON 368)

Practice a realistic behavioral interview by voice, then get specific feedback.

**Flow:** Setup (optional role, length, plus extras) → voice interview with one AI interviewer who asks live follow-ups → feedback report (answer quality, filler words, rambling, pauses, top 3 things to fix).

## Features
- **Setup:** optional target role (with quick-pick chips), length (3 / 5 / 7 questions), experience level, interviewer style (Friendly / Professional / Tough), focus areas, optional job-description paste. Settings are remembered.
- **Device check:** test your microphone and hear the interviewer before starting.
- **Voice interview:** the interviewer speaks each question (text-to-speech, with on-screen captions). The mic starts automatically and shows a live transcript and an answer timer. Press **Done** or <kbd>Space</kbd> to finish. The AI decides after each answer whether to ask a **follow-up** about something you said or move on (Tough mode allows 2 follow-ups per question).
- **Controls:** repeat question, skip question, mute voice, switch between voice and typing mid-answer, end early. You still get a report when you end early.
- **Report:** overall score out of 100, top 3 fixes (each with a "try this" drill), quality / fillers / rambling / pauses / pace tiles, strengths, and a per-question breakdown: score 1–5, STAR check, strengths, fixes, a stronger opening line, and the transcript with filler words highlighted.
- **History:** reports are saved in the browser (localStorage), with a score trend. You can view or delete them.
- **Extras:** save as PDF (print), copy summary, works on phones, keyboard shortcuts, accessible labels.
- **Resilience:** if the AI is down or no key is set, the site automatically switches to **offline practice mode** (built-in question bank, rule-based follow-ups and scoring), so a session never dead-ends.
- **Speed:** each answer is graded in the background while the interview continues, so the final report only needs one short AI call.

## Reviewer sign-in (`/grader`)
The class's AI reviewer can't use a microphone. `/grader` takes the class key (the `GRADER_KEY` environment variable) and signs the visitor in as a fixed test account, "AI Grader", with the same rights as any visitor. For that account the answer mode starts on the typing box. Everything after that (follow-ups, report, History, delete) is the same code as for everyone else. The site has no daily cap, so there is none to lift.

## Tech
- Plain HTML/CSS/JS in `public/`. No build step, no dependencies.
- Voice input: browser Web Speech API (Chrome, Edge, Safari; Firefox users type instead). Voice output: `speechSynthesis`.
- AI: one Netlify Function, `netlify/functions/api.mjs` (`/api/health`, `/api/turn`, `/api/grade`, `/api/summary`), calling **Anthropic** (`ANTHROPIC_API_KEY`) or **OpenAI** (`OPENAI_API_KEY`). The API key stays on the server.
- Filler words, pauses (3 s+ gaps), pace, answer length and time-to-start are measured in the browser. Content quality and rambling are judged by the AI.

## Deploy on Netlify
1. Create a GitHub repo (e.g. `mjackier/interview-simulator`) and push this folder to it.
2. In Netlify: **Add new site → Import an existing project → GitHub →** pick the repo. Netlify reads `netlify.toml`, so leave the build command empty. The publish directory is `public`.
3. **AI access:** Netlify's AI Gateway may provide `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` automatically (the code honors both). Otherwise, under **Site configuration → Environment variables**, add `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`). Optional: `AI_MODEL` to override the model (defaults: `claude-haiku-5-5` / `gpt-4o-mini`).
   Also add `GRADER_KEY` (the class key) to turn on the reviewer sign-in.
4. Trigger a redeploy (**Deploys → Trigger deploy**) so the function picks up the key.
5. Check `https://<your-site>/api/health`. It should show `"ai": true`.
6. Optional custom domain: **Domain management → Add a domain →** e.g. `interview.jackier.xyz`.

> Netlify Drop (drag-and-drop) doesn't deploy functions, so use the GitHub import.
> Voice input needs HTTPS, which Netlify provides automatically.

## Run locally
```bash
ANTHROPIC_API_KEY=sk-ant-... node dev/server.mjs   # http://localhost:8888
GRADER_KEY=anything node dev/server.mjs            # turns on /grader
node dev/server.mjs                                # without a key → offline mode
```
