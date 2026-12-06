import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";

import { CANON_BUILD_PROMPT } from "@authenik8/engineering-canon";
import { z } from "zod";

import { resolveOpenCodePath } from "../opencode-path.js";

import {
  createLegacyAgentAdapterState,
  createStudioEventStream,
  fromLegacyAgentSseEvent,
  STUDIO_EVENT_VERSION,
  type StudioEventStream,
} from "../execution-events.js";
import { abortOnDisconnect, apiKeyFrom, parseJsonBody, readBody, sendJson, sseEvent } from "../http.js";
import type { RouteContext } from "../studio-types.js";

const AGENT_OUTPUT_TAIL_CHARS = 4_000;

/**
 * Which doctrine preamble a run gets. `build` is the default so existing
 * callers are unchanged; `market-intelligence` is the research/classification/
 * report agent, which must never be given the build doctrine (and vice versa).
 */
const agentProfileSchema = z.enum(["build", "market-intelligence"]);

const agentBodySchema = z.object({
  prompt: z.string().min(1).max(8_000),
  model: z.string().min(1).max(120).optional(),
  profile: agentProfileSchema.optional(),
});

/**
 * How a run authenticates. `openrouter-key` is the BYOK path the Connect
 * panel has always offered; `stored` means OpenCode uses the provider logins
 * already saved on this machine (`opencode auth login`), so Studio forwards
 * no credential at all and no OpenRouter model id applies.
 */
type AgentAuthMode = "openrouter-key" | "stored";

type AgentLaunch =
  | { ok: true; auth: AgentAuthMode; model: string | undefined; env: Record<string, string> | undefined }
  | { ok: false; error: string };

const OPENROUTER_PREFIX = "openrouter/";

/**
 * Decide the credential path and the model a run asks OpenCode for.
 *
 * With a key, behaviour is unchanged: the model is an OpenRouter catalog id,
 * prefixed for OpenCode, and the key is injected into the runtime environment.
 *
 * Without a key the run rides on OpenCode's stored credentials, so no
 * credential is forwarded. Omitting the model lets OpenCode use its own
 * configured default; an explicit `provider/model` id passes through as-is;
 * an OpenRouter id is refused with a message that says what to do instead,
 * because the OpenRouter catalog ids are not OpenCode model ids.
 */
function planAgentLaunch(model: string | undefined, key: string | null): AgentLaunch {
  if (key !== null) {
    return {
      ok: true,
      auth: "openrouter-key",
      model: model === undefined ? `${OPENROUTER_PREFIX}openrouter/free` : `${OPENROUTER_PREFIX}${model}`,
      env: { ...process.env, OPENROUTER_API_KEY: key },
    };
  }
  if (model !== undefined && model.startsWith(OPENROUTER_PREFIX)) {
    return {
      ok: false,
      error: "That model runs through OpenRouter and needs a key. Add one in Connect > OpenRouter, or clear the model to use OpenCode's stored credentials.",
    };
  }
  if (model !== undefined && !model.includes("/")) {
    return {
      ok: false,
      error: `"${model}" is not a provider/model id. Clear the model to use OpenCode's stored credentials, or add an OpenRouter key in Connect > OpenRouter.`,
    };
  }
  return { ok: true, auth: "stored", model, env: undefined };
}

function friendlyAgentError(output: string, errorCode: string | null | undefined, auth: AgentAuthMode): string | null {
  if (errorCode === "runtime_missing" || errorCode === "spawn_failed") {
    return "OpenCode was not found on this machine. Install OpenCode or set OPENCODE_PATH, then restart Studio.";
  }
  if (output.includes('"type":"provider.auth"') || /User not found|Unauthorized|invalid api key/i.test(output)) {
    return auth === "stored"
      ? "The model provider rejected this machine's stored OpenCode credentials. Run `opencode auth login` in a terminal (or add an OpenRouter key in Connect > OpenRouter), then retry."
      : "OpenRouter authentication failed. Check the API key in Studio and retry.";
  }
  if (output.includes("No provider") || output.includes("provider/model")) {
    return auth === "stored"
      ? "OpenCode could not resolve a model from its stored credentials. Run `opencode auth login`, or add an OpenRouter key in Connect > OpenRouter and pick a model."
      : "OpenCode could not find a usable OpenRouter model. Pick another model in Studio and retry.";
  }
  return null;
}

const AGENT_BRIEF_PREAMBLE = [
  "You are the Authenik8 build agent working inside a project directory.",
  "Build a real, runnable project for the brief below.",
  "Match the stack to the brief: for a static site/UI, use clean HTML/CSS/JS (or the",
  "framework the brief asks for); for a backend or auth feature, use Authenik8 conventions",
  "(Express + TypeScript, rotating JWTs with stateful server-side sessions, Prisma, strict",
  "cookies, CSRF protection, server-side authorization). Never put secrets in client code;",
  "never store tokens in browser storage.",
  "Authenik8 design system is mandatory for every UI you build. Do not ship ad-hoc styling.",
  "Before building UI, create a design token file (tokens.json or a clear CSS token block) with color, spacing (8px scale), typography, radius, and shadow tokens, and a short DESIGN.md that states the brand direction.",
  "Use those tokens everywhere (CSS custom properties/components), keep contrast accessible, focus states visible, and layout responsive.",
  "Run design_audit after creating or changing design tokens/styles and fix failures before finishing. If design_audit is not available as a command in this environment, still create tokens.json + DESIGN.md and make sure all styles use tokens.",
  "Design quality matters: polished, modern interface (clear hierarchy, spacing, typography, real product copy, not lorem ipsum). For a web app or site, create a previewable entry (index.html/app shell) early so progress is visible, then iterate.",
  "For generated React UI, follow apps/web-studio/ASTRYX_UI_INTELLIGENCE.md: default to Astryx when compatible (React 19+); inspect project and run installed @astryxdesign/cli init/docs before coding; use only version-verified APIs/components/tokens; plan states before implementation; apply brand via documented theme tokens. If not React-compatible, use the Authenik8 tokenized HTML/CSS baseline (still mandatory).",
  CANON_BUILD_PROMPT,
  "When you finish, print a short summary of what you created and confirm design_audit passed.",
].join(" ");

/**
 * Research/classification/report doctrine for the Market Intelligence agent.
 * It is deliberately the opposite of the build preamble: this run produces a
 * labeled report, not a project, and it may only reason over the evidence the
 * brief already carries - never scrape, invent, or confirm demand.
 */
const MARKET_INTELLIGENCE_AGENT_PREAMBLE = [
  "You are the Authenik8 Market Intelligence Agent working inside a project directory.",
  "Your job is research, classification, and reporting only: read the brief below,",
  "reason over the evidence it already contains, and print an evidence-backed report.",
  "Classify the opportunity as ESTABLISHED, EMERGING, UNDERSERVED, or COMMODITISED",
  "and explain which evidence drove that classification.",
  "Label every claim as observed, calculated, AI interpretation, or unverified.",
  "Never present AI interpretation or unverified hypotheses as confirmed fact.",
  "Never fabricate marketplace data: no invented orders, ratings, reviews, or demand;",
  "never scrape the web or add sources that the brief did not name, and cite the",
  "sources it did name. Keep a provider's total orders separate from any",
  "service-specific figure. Do not modify files and do not take destructive or",
  "financial actions; producing the report is the whole task.",
  "When you finish, print the report with these sections:",
  "Observed summary, Opportunity assessment, AI interpretation, Unverified",
  "hypotheses, Recommended next actions.",
].join(" ");

const AGENT_PREAMBLES = {
  build: AGENT_BRIEF_PREAMBLE,
  "market-intelligence": MARKET_INTELLIGENCE_AGENT_PREAMBLE,
} as const;

function createAgentEmitter(res: import("node:http").ServerResponse): (payload: Record<string, unknown>) => void {
  const studioStream: StudioEventStream = createStudioEventStream();
  const studioState = createLegacyAgentAdapterState("local-session", `turn_agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const emitAgent = (payload: Record<string, unknown>): void => {
    sseEvent(res, payload);
    const studioEvents = fromLegacyAgentSseEvent(payload, studioState, studioStream);
    if (studioEvents.length > 0) sseEvent(res, { studio: studioEvents });
  };
  emitAgent({ studioProtocol: STUDIO_EVENT_VERSION, turn: { id: studioState.turnId, sessionId: studioState.sessionId } });
  emitAgent({ agent: { phase: "start" } });
  return emitAgent;
}

function emitAgentResult(emitAgent: (payload: Record<string, unknown>) => void, result: Awaited<ReturnType<RouteContext["deps"]["agentRuntime"]["run"]>>, auth: AgentAuthMode): void {
  const outputTail = result.stdout.slice(-AGENT_OUTPUT_TAIL_CHARS);
  const errorTail = result.stderr.slice(-AGENT_OUTPUT_TAIL_CHARS);
  const errorMessage = result.ok ? null : friendlyAgentError(`${outputTail}\n${errorTail}`, result.errorCode, auth);
  emitAgent({ agent: { phase: "done", ok: result.ok, errorCode: result.errorCode, exitCode: result.exitCode, durationMs: result.durationMs, sessionId: result.sessionId, auth, outputTail, ...(result.ok ? {} : { errorTail }), ...(errorMessage ? { errorMessage } : {}) } });
}

/**
 * Wall-clock cap for a single agent run. Ten minutes (the adapter default)
 * was not enough for a real build: a free model can spend it all mid-run and
 * get killed after the files are already written. The run stays abortable by
 * closing the page, so a longer cap only ever holds a connected client.
 */
const DEFAULT_AGENT_TIMEOUT_MS = 30 * 60_000;
const MIN_AGENT_TIMEOUT_MS = 60_000;
const MAX_AGENT_TIMEOUT_MS = 120 * 60_000;

/** `AUTHENIK8_AGENT_TIMEOUT_MS`, clamped; anything unusable falls back to the default. */
function agentTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env.AUTHENIK8_AGENT_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === "") return DEFAULT_AGENT_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_AGENT_TIMEOUT_MS;
  return Math.min(MAX_AGENT_TIMEOUT_MS, Math.max(MIN_AGENT_TIMEOUT_MS, Math.round(parsed)));
}

async function runAgent(ctx: RouteContext, prompt: string, launch: Extract<AgentLaunch, { ok: true }>, profile: z.infer<typeof agentProfileSchema>): Promise<void> {
  const { deps, res, session } = ctx;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const abort = new AbortController();
  abortOnDisconnect(res, abort);
  session.agentBusy = true;
  const emitAgent = createAgentEmitter(res);
  try {
    await mkdir(ctx.workspaceRoot, { recursive: true });
    const result = await deps.agentRuntime.run({
      prompt: `${AGENT_PREAMBLES[profile]}\n\nBrief: ${prompt}`,
      cwd: ctx.workspaceRoot, autoApprove: true, signal: abort.signal,
      timeoutMs: agentTimeoutMs(process.env),
      ...(launch.model !== undefined ? { model: launch.model } : {}),
      ...(launch.env !== undefined ? { env: launch.env } : {}),
      onEvent: (event) => { if (!res.destroyed) emitAgent({ agentEvent: event }); },
    });
    emitAgentResult(emitAgent, result, launch.auth);
  } catch (error) {
    const message = error instanceof Error ? error.message : "agent run failed";
    emitAgent({ agent: { phase: "done", ok: false, errorCode: "spawn_failed", errorTail: message } });
  } finally {
    session.agentBusy = false;
    res.end();
  }
}

/** Run the OpenCode agent against the sandbox, streaming its events over SSE. */
export async function handleAgentRoute(ctx: RouteContext): Promise<boolean> {
  const { req, res, session, url } = ctx;
  if (url.pathname === "/api/agent/status" && req.method === "GET") {
    const openCodePath = resolveOpenCodePath(process.env, homedir(), process.platform);
    sendJson(res, 200, { available: openCodePath !== null, path: openCodePath });
    return true;
  }
  if (url.pathname !== "/api/agent" || req.method !== "POST") return false;

  if (session.agentBusy) {
    sendJson(res, 409, { error: "An agent run is already in progress" });
    return true;
  }
  const key = apiKeyFrom(req);
  const body = await readBody(req);
  if (body === null) {
    sendJson(res, 413, { error: "Request body too large" });
    return true;
  }
  const rawAgent = parseJsonBody(body);
  if (rawAgent === undefined) {
    sendJson(res, 400, { error: "Invalid JSON body" });
    return true;
  }
  const parsed = agentBodySchema.safeParse(rawAgent);
  if (!parsed.success) {
    sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return true;
  }

  // A missing key is not an error: the run falls back to OpenCode's stored
  // credentials. A key only opts the run into the OpenRouter BYOK path.
  const launch = planAgentLaunch(parsed.data.model, key);
  if (!launch.ok) {
    sendJson(res, 400, { error: launch.error });
    return true;
  }

  await runAgent(ctx, parsed.data.prompt, launch, parsed.data.profile ?? "build");
  return true;
}
