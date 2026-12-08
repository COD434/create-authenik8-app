import type { ModelInfo } from "@authenik8/models";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";

import { apiKeyFrom, sendJson } from "../http.js";
import { resolveOpenCodePath } from "../opencode-path.js";
import { FALLBACK_MODEL, type RouteContext } from "../studio-types.js";

const execFileAsync = promisify(execFile);

async function listOpenCodeModels(): Promise<Array<{ id: string; name: string; contextLength: number | null }>> {
  const command = resolveOpenCodePath(process.env, homedir(), process.platform) ?? process.env.OPENCODE_PATH?.trim() ?? "opencode";
  const { stdout } = await execFileAsync(command, ["models"], {
    timeout: 15000,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
  });
  const ids = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.includes("/"));
  // Keep the list usable; show connected providers first-ish by leaving order
  // but cap to avoid a huge select.
  return ids.slice(0, 200).map((id) => ({ id, name: id, contextLength: null }));
}

/**
 * Model discovery.
 * - source=openrouter (default): free, tool-capable OpenRouter models.
 * - source=opencode: models available through the local OpenCode CLI.
 */
export async function handleModelRoutes(ctx: RouteContext): Promise<boolean> {
  const { deps, req, res, url } = ctx;
  if (url.pathname !== "/api/models" || req.method !== "GET") return false;

  const source = url.searchParams.get("source") ?? "openrouter";
  if (source === "opencode") {
    try {
      const models = await listOpenCodeModels();
      sendJson(res, 200, { models, source: "opencode" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not list OpenCode models";
      const friendly = /ENOENT|not found/i.test(message)
        ? "OpenCode was not found on this machine. Install OpenCode or set OPENCODE_PATH."
        : message;
      sendJson(res, 502, {
        error: friendly,
        source: "opencode",
      });
    }
    return true;
  }

  const key = apiKeyFrom(req);
  // Zero-key browsing: OpenRouter's catalog is public data, so the list
  // loads with no key at all. The key is only ever required to SEND -
  // a developer must be able to come in, look at the models, and start
  // building before any registration.
  let all: ModelInfo[];
  if (key !== null) {
    try {
      all = await deps.gatewayFor(key).listModels();
    } catch (error) {
      sendJson(res, 502, { error: error instanceof Error ? error.message : "Model discovery failed" });
      return true;
    }
  } else if (deps.publicModels === undefined) {
    sendJson(res, 502, { error: "Keyless model browsing is not available in this deployment; add an OpenRouter key." });
    return true;
  } else {
    try {
      all = await deps.publicModels();
    } catch (error) {
      sendJson(res, 502, { error: error instanceof Error ? error.message : "Model discovery failed" });
      return true;
    }
  }
  const models = all.filter((model) => model.isFree && model.supportsTools);
  // Predictable default: the app-traffic-accepting auto-router first.
  const ranked = [
    ...models.filter((model) => model.id === FALLBACK_MODEL),
    ...models.filter((model) => model.id !== FALLBACK_MODEL),
  ];
  sendJson(res, 200, {
    models: ranked.map((model) => ({ id: model.id, name: model.name, contextLength: model.contextLength })),
    source: "openrouter",
  });
  return true;
}
