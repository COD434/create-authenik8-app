import type { IncomingMessage, ServerResponse } from "node:http";

import type { AgentRuntime } from "@authenik8/agent-adapter";
import type { ModelInfo, ModelsGateway } from "@authenik8/models";

import type { LeaseManager } from "./directory-lease.js";
import { RUNTIME_CONTEXT_PREFIX } from "./runtime-context.js";
import type { Runner, RunnerHandlers } from "./runner.js";
import { SessionLog } from "./session-log.js";
import { DEFAULT_SESSION_ID, sessionLogPath, sessionWorkspaceRoot } from "./session-store.js";
import type { Bridge } from "./template-bridge.js";

/** The auto-router accepts app traffic, so it is the reliable first-run default. */
export const FALLBACK_MODEL = "openrouter/free";

export type WebStudioDeps = {
  /** Build a gateway for one request's key; the server stores nothing. */
  gatewayFor(apiKey: string): Pick<ModelsGateway, "listModels" | "chatStream">;
  /**
   * Keyless model discovery for zero-key browsing (OpenRouter's public
   * catalog). Optional for tests; startStudio wires the real one.
   */
  publicModels?: () => Promise<ModelInfo[]>;
  /** Sandbox root for tool execution; created on demand. */
  sandboxRoot: string;
  /**
   * Character budget for the model-visible history. Older tool results are
   * summarized above it; the durable log is never rewritten. Defaults to
   * DEFAULT_CONTEXT_BUDGET_CHARS.
   */
  contextBudgetChars?: number;
  /**
   * Parent tool rounds before one final no-tools summary call. Defaults to
   * DEFAULT_MAX_TOOL_ROUNDS and is clamped to 1..MAX_TOOL_ROUNDS_CAP.
   */
  maxToolRounds?: number;
  /** The coding-agent runtime (OpenCode). Triggered only by explicit user action. */
  agentRuntime: AgentRuntime;
  /** Project runner factory (npm install/start). Fixed commands, user-triggered. */
  createRunner(handlers: RunnerHandlers): Runner;
  /**
   * Template bridge override (tests). When absent, the route resolves
   * AUTHENIK8_CLI_PATH / the host npm against the real environment.
   */
  bridge?: Bridge;
  /**
   * Outbound HTTP for user-triggered Supabase checks and static deploys.
   * Tests inject a fake; production uses the global fetch. Tokens still
   * arrive per request and are never stored.
   */
  integrationFetch?: typeof fetch;
  /**
   * Absolute path to the installed build's `update.json`, exported by the
   * Windows launcher (ADR-0011). Absent in dev and npm runs: no path means
   * every auto-update route answers that updates are unavailable.
   */
  updateManifestPath?: string;
  /**
   * Launch the staged update helper detached (production wires the real
   * spawn in `startStudio`; tests inject a recorder). Absent means apply
   * cannot run: deny by default rather than spawn from a bare test server.
   */
  spawnUpdateHelper?: (command: string, args: string[]) => void;
};

export type StudioSession = {
  /**
   * Durable conversation log, created on first use so a caller may set the
   * sandbox root after the server object exists (the tests do exactly that).
   * Switching sessions drops this instance; the new file loads on demand.
   */
  log: SessionLog | null;
  /** The conversation the chat routes read and append to. */
  activeSessionId: string;
  agentBusy: boolean;
  chatBusy: boolean;
  runRes: ServerResponse | null;
  /** Local dev-server port detected from run output; used to proxy /preview/. */
  runPort: number | null;
};

/** Everything one route needs: dependencies, per-process state, and the wire. */
export type RouteContext = {
  deps: WebStudioDeps;
  session: StudioSession;
  runner: Runner;
  leases: LeaseManager;
  maxToolRounds: number;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** Active session's project workspace (per-session; not the log base). */
  workspaceRoot: string;
};

export function sessionLog(deps: WebStudioDeps, session: StudioSession): SessionLog {
  session.log ??= new SessionLog(sessionLogPath(deps.sandboxRoot, session.activeSessionId));
  return session.log;
}

/** Resolve the per-session workspace root from the base sandbox root. */
export function workspaceRootForSession(baseRoot: string, sessionId: string): string {
  return sessionWorkspaceRoot(baseRoot, sessionId);
}

/** Active session's project workspace, computed from the (mutable) base root. */
export function activeWorkspaceRoot(deps: WebStudioDeps, session: StudioSession): string {
  return sessionWorkspaceRoot(deps.sandboxRoot, session.activeSessionId);
}

/**
 * Append the runtime context only when it differs from the last one in the
 * log. The reminder is a logged system message, not UI state, so a replay
 * sees exactly what the model saw.
 */
export async function ensureRuntimeContext(log: SessionLog, content: string): Promise<void> {
  const history = await log.history();
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (message === undefined || message.role !== "system") continue;
    if (!message.content.startsWith(RUNTIME_CONTEXT_PREFIX)) continue;
    if (message.content === content) return;
    break;
  }
  await log.append({ role: "system", content });
}
