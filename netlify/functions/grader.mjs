// Sign-in for the class's AI reviewer, which can't use a microphone.
// Routes: GET/POST /grader, GET /api/me, GET /api/logout
// The class key lives only in the GRADER_KEY environment variable. The right key signs the
// visitor in as one fixed test account, "AI Grader", with the same rights as any visitor.
import crypto from "node:crypto";

export const config = { path: ["/grader", "/api/me", "/api/logout"] };

const COOKIE = "grader";
const MAX_AGE = 30 * 24 * 3600; // seconds
const key = () => process.env.GRADER_KEY || "";

const digest = (s) => crypto.createHash("sha256").update(s).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
const mac = (exp) => crypto.createHmac("sha256", key()).update(`ai-grader.${exp}`).digest("base64url");

function signedIn(req) {
  const m = /(?:^|;\s*)grader=(\d+)\.([\w-]+)/.exec(req.headers.get("cookie") || "");
  return Boolean(key() && m && Number(m[1]) > Date.now() && same(m[2], mac(m[1])));
}

function cookie(req, value, maxAge) {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const redirect = (req, value, maxAge) =>
  new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie(req, value, maxAge), "cache-control": "no-store" } });

const page = (status, error = "") =>
  new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex" />
  <title>Reviewer sign-in: Mock Interview Coach</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <header class="topbar"><div class="wrap topbar-inner"><a href="/" class="brand"><span class="brand-name">Mock Interview Coach</span></a></div></header>
  <main class="wrap">
    <form class="card" method="post" action="/grader" style="max-width:420px;margin:48px auto">
      <h1 class="card-title">Reviewer sign-in</h1>
      <div class="field">
        <label for="key">Class key</label>
        <input id="key" name="key" type="password" autocomplete="off" required autofocus style="width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:10px;font:inherit" />
      </div>
      ${error ? `<p role="alert" style="color:var(--bad)">${error}</p>` : ""}
      <button class="btn btn-primary">Sign in</button>
    </form>
  </main>
</body>
</html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

export default async (req) => {
  const path = new URL(req.url).pathname;
  if (path === "/api/me") {
    return Response.json({ user: signedIn(req) ? { name: "AI Grader", grader: true } : null }, { headers: { "cache-control": "no-store" } });
  }
  if (path === "/api/logout") return redirect(req, "", 0);

  if (req.method !== "POST") return page(200);
  if (!key()) return page(503, "Reviewer sign-in isn't set up on this server yet.");
  const given = new URLSearchParams((await req.text()).slice(0, 4096)).get("key") || "";
  if (!same(given.trim(), key())) return page(401, "That class key isn't right. You are not signed in.");
  const exp = Date.now() + MAX_AGE * 1000;
  return redirect(req, `${exp}.${mac(exp)}`, MAX_AGE);
};
