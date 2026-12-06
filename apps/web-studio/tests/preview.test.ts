import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { servePreview } from "../src/preview.js";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    resolve(typeof addr === "object" && addr ? addr.port : 0);
  }));
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("servePreview proxy", () => {
  let sandbox: string;
  let upstream: http.Server;
  let upstreamPort: number;
  let lastMethod = "";
  let lastBody = "";

  beforeAll(async () => {
    sandbox = await mkdtemp(path.join(tmpdir(), "a8-preview-"));
    upstream = http.createServer((req, res) => {
      lastMethod = req.method ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        lastBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, method: lastMethod, path: req.url, body: lastBody }));
      });
    });
    upstreamPort = await listen(upstream);
  });

  afterAll(async () => {
    await close(upstream);
    await rm(sandbox, { recursive: true, force: true });
  });

  it("proxies POST body to the running dev server", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      servePreview(sandbox, url, req, res, upstreamPort);
    });
    const port = await listen(server);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/preview/api/hello?x=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "world" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json() as { ok: boolean; method: string; path: string; body: string };
      expect(body.ok).toBe(true);
      expect(body.method).toBe("POST");
      expect(body.path).toBe("/api/hello?x=1");
      expect(body.body).toContain("world");
    } finally {
      await close(server);
    }
  });

  it("returns 405 for non-GET static preview requests when no run port", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      servePreview(sandbox, url, req, res, null);
    });
    const port = await listen(server);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/preview/`, { method: "POST", body: "x" });
      expect(res.status).toBe(405);
    } finally {
      await close(server);
    }
  });

  it("serves root index.html when present (static mode)", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    await writeFile(path.join(sandbox, "index.html"), "<!doctype html><body>root</body>", "utf8");
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      servePreview(sandbox, url, req, res, null);
    });
    const port = await listen(server);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/preview/`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("root");
    } finally {
      await close(server);
      await rm(path.join(sandbox, "index.html"), { force: true });
    }
  });

  it("returns a branded placeholder when no preview file exists", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      servePreview(sandbox, url, req, res, null);
    });
    const port = await listen(server);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/preview/`);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain("Your preview will appear here.");
      expect(text).toContain("Authenik8 Studio");
    } finally {
      await close(server);
    }
  });

  it("falls back to a one-level subdir index.html when root is missing", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(path.join(sandbox, "myapp"), { recursive: true });
    await writeFile(path.join(sandbox, "myapp", "index.html"), "<!doctype html><body>subdir</body>", "utf8");
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      servePreview(sandbox, url, req, res, null);
    });
    const port = await listen(server);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/preview/`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("subdir");
    } finally {
      await close(server);
      await rm(path.join(sandbox, "myapp"), { recursive: true, force: true });
    }
  });
});
