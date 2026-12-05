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
  res.end(
    "<!doctype html><meta charset='utf-8'><body style=\"font-family:system-ui;background:#0b0e14;"
    + "color:#8b94a7;display:grid;place-items:center;height:100vh;margin:0\">"
    + "<p>Nothing here yet - ask the assistant to build it.</p></body>",
  );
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
