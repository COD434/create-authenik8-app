import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { resolveInsideSandbox } from "./tools.js";

/** Preview content types: strict allow-list, default octet-stream. */
const PREVIEW_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function previewNotFound(res: ServerResponse): void {
  res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Preview</title>
<style>
  :root{--bg:#0b0f14;--surface:#121826;--text:#e8edf5;--muted:#9aa7b8;--line:#26324a;--accent:#5ee2a0;--font:ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:32px;background:radial-gradient(900px 420px at 20% -10%,#18304a 0%,transparent 60%),var(--bg);color:var(--text);font-family:var(--font)}
  .card{max-width:520px;width:100%;padding:28px 28px 24px;border:1px solid var(--line);border-radius:16px;background:linear-gradient(180deg,#1a2335,var(--surface));box-shadow:0 10px 30px rgba(0,0,0,.25)}
  .eyebrow{margin:0 0 12px;color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
  h1{margin:0;font-size:28px;line-height:1.2;letter-spacing:-.01em}
  p{margin:12px 0 0;color:var(--muted);line-height:1.6}
  .dots{display:flex;gap:8px;margin-top:20px}.dots span{width:8px;height:8px;border-radius:50%;background:var(--accent);opacity:.25;animation:pulse 1.2s ease-in-out infinite}.dots span:nth-child(2){animation-delay:.2s}.dots span:nth-child(3){animation-delay:.4s}
  @keyframes pulse{0%,100%{opacity:.25;transform:scale(.9)}50%{opacity:1;transform:scale(1)}}
</style>
<body><div class="card" role="status" aria-live="polite">
  <p class="eyebrow">Authenik8 Studio</p>
  <h1>Your preview will appear here.</h1>
  <p>Ask the assistant to build something. The first page will show up automatically as it's created.</p>
  <div class="dots" aria-hidden="true"><span></span><span></span><span></span></div>
</div></body>`);
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

function buildProxyHeaders(incoming: IncomingMessage, runPort: number): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (HOP_BY_HOP.has(key.toLowerCase()) || value === undefined) continue;
    if (key.toLowerCase() === "host") continue;
    headers[key] = value;
  }
  headers["host"] = `127.0.0.1:${runPort}`;
  headers["origin"] = `http://127.0.0.1:${runPort}`;
  return headers;
}

/**
 * Proxy /preview/* to a locally running dev server. Used only for a port
 * detected from the active run's own output (loopback only). Falls back to
 * static serving when the dev server is not reachable yet.
 */
function proxyPreview(runPort: number, url: URL, req: IncomingMessage, res: ServerResponse, fallback: () => void): void {
  const requestPath = url.pathname === "/preview" ? "/" : url.pathname.slice("/preview".length) || "/";
  const method = req.method ?? "GET";
  const upstreamReq = http.request(
    {
      hostname: "127.0.0.1",
      port: runPort,
      path: requestPath + url.search,
      method,
      headers: buildProxyHeaders(req, runPort),
    },
    (upstream) => {
      const status = upstream.statusCode ?? 502;
      const headers = { ...upstream.headers };
      headers["cache-control"] = "no-store";
      res.writeHead(status, headers);
      upstream.pipe(res);
    },
  );
  const canFallback = method === "GET" || method === "HEAD";
  const onFail = () => {
    if (res.headersSent) return;
    if (canFallback) { fallback(); return; }
    res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "Preview dev server unavailable" }));
  };
  upstreamReq.on("error", onFail);
  upstreamReq.setTimeout(5000, () => { upstreamReq.destroy(); onFail(); });
  res.on("close", () => { if (!upstreamReq.destroyed) upstreamReq.destroy(); });
  if (method === "GET" || method === "HEAD") {
    upstreamReq.end();
  } else {
    req.pipe(upstreamReq);
    req.on("error", () => upstreamReq.destroy());
  }
}

async function findRootIndex(sandboxRoot: string): Promise<string | null> {
  const root = path.join(sandboxRoot, "index.html");
  const rootExists = await stat(root).then((s) => s.isFile()).catch(() => false);
  if (rootExists) return root;
  // One-level fallback: common when a project is scaffolded in a subdir.
  let entries: Array<{ name: string; isDirectory(): boolean }> = [];
  try { entries = await readdir(sandboxRoot, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const candidate = path.join(sandboxRoot, entry.name, "index.html");
    const ok = await stat(candidate).then((s) => s.isFile()).catch(() => false);
    if (ok) return candidate;
  }
  return null;
}

function serveStaticPreview(sandboxRoot: string, url: URL, res: ServerResponse, headOnly = false): void {
  let requested = "";
  if (url.pathname !== "/preview" && url.pathname !== "/preview/") {
    try {
      requested = decodeURIComponent(url.pathname.slice("/preview/".length));
    } catch {
      previewNotFound(res);
      return;
    }
  }

  const sendFile = (file: string, content: Buffer): void => {
    const type = PREVIEW_CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
    res.end(headOnly ? undefined : content);
  };

  if (requested === "") {
    void findRootIndex(sandboxRoot)
      .then((target) => {
        if (target === null) { previewNotFound(res); return; }
        return readFile(target).then((content) => sendFile(target, content));
      })
      .catch(() => previewNotFound(res));
    return;
  }

  const segments = requested.split("/");
  if (segments.some((segment) => segment === "" || segment.startsWith("."))) {
    previewNotFound(res);
    return;
  }
  const resolved = resolveInsideSandbox(sandboxRoot, requested);
  if (resolved === null) {
    previewNotFound(res);
    return;
  }
  let target = resolved;
  void stat(target)
    .then((info) => {
      if (info.isDirectory()) target = path.join(target, "index.html");
      return readFile(target);
    })
    .then((content) => sendFile(target, content))
    .catch(() => previewNotFound(res));
}

function methodNotAllowed(res: ServerResponse): void {
  res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ error: "Method not allowed" }));
}

/**
 * Serve the sandbox preview.
 *
 * Static mode (default): read-only file serving, path-guarded through the
 * sandbox guard. Used for static HTML/CSS/JS projects.
 *
 * Live-server mode: when a local dev server port is detected from the active
 * run output, proxy /preview/* to 127.0.0.1:<port> so fullstack apps render
 * while running. Falls back to static serving on connection failure.
 *
 * The studio UI embeds this in a sandboxed iframe (opaque origin), so
 * model-written scripts cannot reach the chat or the key.
 */
export function servePreview(sandboxRoot: string, url: URL, req: IncomingMessage, res: ServerResponse, runPort: number | null = null): void {
  const method = req.method ?? "GET";
  const serveStatic = () => serveStaticPreview(sandboxRoot, url, res, method === "HEAD");
  if (typeof runPort === "number" && Number.isInteger(runPort) && runPort > 0 && runPort < 65536) {
    proxyPreview(runPort, url, req, res, serveStatic);
    return;
  }
  if (method !== "GET" && method !== "HEAD") {
    methodNotAllowed(res);
    return;
  }
  serveStatic();
}
