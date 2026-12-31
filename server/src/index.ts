// Standalone server for Render (or any Node host): serves the built
// client from client/dist and the game API at POST /api/<action>
// with a JSON body of args, returning the same envelope the Space
// version used. Rooms are in memory only — a restart or free-tier
// sleep clears them.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handlers } from "./game";

const PORT = Number(process.env.PORT ?? 3000);
const DIST = fileURLToPath(new URL("../../client/dist", import.meta.url));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".mp3": "audio/mpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

// Serialize API calls so two near-simultaneous requests (both
// clients polling/advancing) can never interleave mid-mutation.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname.startsWith("/api/")) {
      const action = url.pathname.slice("/api/".length).toLowerCase();
      const handler = handlers[action];
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      if (req.method !== "POST" || !handler) {
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: "not found", code: null, token: null, state: null }));
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16_384) { req.destroy(); return; }
      }
      let args: Record<string, unknown> = {};
      try { args = body ? JSON.parse(body) : {}; } catch { /* empty args */ }
      try {
        const envelope = await serialized(() => handler(args));
        res.end(JSON.stringify(envelope));
      } catch (err) {
        console.error(action, err);
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: "サーバーで問題が起きたよ。", code: null, token: null, state: null }));
      }
      return;
    }

    if (url.pathname === "/healthz") {
      res.setHeader("content-type", "text/plain");
      res.end("ok");
      return;
    }

    // Static files, falling back to index.html for the SPA root.
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    const filePath = join(DIST, rel === "/" || rel === "." ? "index.html" : rel);
    try {
      const data = await readFile(filePath);
      res.setHeader("content-type", MIME[extname(filePath)] ?? "application/octet-stream");
      res.setHeader(
        "cache-control",
        filePath.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
      );
      res.end(data);
    } catch {
      try {
        const data = await readFile(join(DIST, "index.html"));
        res.setHeader("content-type", MIME[".html"] as string);
        res.setHeader("cache-control", "no-cache");
        res.end(data);
      } catch {
        res.statusCode = 500;
        res.end("client not built: run npm run build");
      }
    }
  })();
});

server.listen(PORT, () => {
  console.log(`roulette server listening on :${PORT}`);
});
