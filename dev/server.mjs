// Local dev server: serves /public and routes /api/* to the Netlify function.
// Usage: ANTHROPIC_API_KEY=... node dev/server.mjs   (no key = offline mode)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import api from "../netlify/functions/api.mjs";
import grader, { config as graderConfig } from "../netlify/functions/grader.mjs";
const root = new URL("../public/", import.meta.url).pathname;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const isGrader = graderConfig.path.includes(url.pathname);
  if (isGrader || url.pathname.startsWith("/api/")) {
    const body = req.method === "POST" ? await new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); }) : undefined;
    const r = await (isGrader ? grader : api)(new Request(url, { method: req.method, headers: req.headers, body }));
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()); return;
  }
  const p = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
  if (!p.startsWith(root)) { res.writeHead(403); return res.end(); }
  try { const f = await readFile(p); res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream" }); res.end(f); }
  catch { res.writeHead(404); res.end("Not found"); }
}).listen(process.env.PORT || 8888, () => console.log("http://localhost:" + (process.env.PORT || 8888)));
