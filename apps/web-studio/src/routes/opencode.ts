import type { RouteContext } from "../studio-types.js";
import { sendJson } from "../http.js";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { resolveOpenCodePath } from "../opencode-path.js";

function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { out += d.toString("utf8"); });
    child.on("error", () => resolve({ code: 1, out: "" }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

export async function handleOpenCodeRoute(ctx: RouteContext): Promise<boolean> {
  const { req, res, url } = ctx;
  if (url.pathname !== "/api/opencode/status") return false;
  if (req.method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }); return true; }

  const exe = resolveOpenCodePath(process.env, homedir(), process.platform);
  if (!exe) {
    sendJson(res, 200, { installed: false, connected: false, providers: [], command: "opencode auth login" });
    return true;
  }
  const version = await run(exe, ["--version"]);
  if (version.code !== 0) {
    sendJson(res, 200, { installed: false, connected: false, providers: [], command: "opencode auth login" });
    return true;
  }
  const auth = await run(exe, ["auth", "list"]);
  const providers: string[] = [];
  for (const line of auth.out.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9._-]+)\s+.+\s+(stored|environment)\s*$/i.exec(line);
    if (m && m[1]) providers.push(m[1]);
  }
  sendJson(res, 200, {
    installed: true,
    connected: providers.length > 0,
    providers,
    command: "opencode auth login",
  });
  return true;
}