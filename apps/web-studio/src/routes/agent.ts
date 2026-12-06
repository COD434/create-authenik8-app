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

function friendlyAgentError(output: string, errorCode?: string | null): string | null {
  if (errorCode === "runtime_missing" || errorCode === "spawn_failed") {
    return "OpenCode was not found on this machine. Install OpenCode or set OPENCODE_PATH, then restart Studio.";
  }
  if (output.includes('"type":"provider.auth"') || /User not found|Unauthorized|invalid api key/i.test(output)) {
    return "OpenRouter authentication failed. Check the API key in Studio and retry.";
  }
  if (output.includes("No provider") || output.includes("provider/model")) {
    return "OpenCode could not find a usable OpenRouter model. Pick another model in Studio and retry.";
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
  "Design quality matters: ship a polished, modern interface (clear hierarchy, spacing,",
  "typography, responsive layout, accessible contrast/focus states). Use coherent CSS",
  "custom properties (design tokens) and real product copy, not lorem ipsum. For a web",
  "app or site, create a previewable entry (index.html/app shell) early so progress is",
  "visible, then iterate. Match the user's described style when they give one.",
  "For generated React UI, follow apps/web-studio/ASTRYX_UI_INTELLIGENCE.md: default to Astryx",
  "when compatible (React 19+); inspect project and run installed @astryxdesign/cli init/docs before",
  "coding; use only version-verified APIs/components/tokens; plan states before implementation;",
  "apply brand via documented theme tokens; keep UI accessible/responsive/real. If not React-compatible,",
  "do not force Astryx; use the Authenik8 tokenized HTML/CSS baseline.",
  CANON_BUILD_PROMPT,
  "When you finish, print a short summary of what you created.",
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

function emitAgentResult(emitAgent: (payload: Record<string, unknown>) => void, result: Awaited<ReturnType<RouteContext["deps"]["agentRuntime"]["run"]>>): void {
  const outputTail = result.stdout.slice(-AGENT_OUTPUT_TAIL_CHARS);
  const errorTail = result.stderr.slice(-AGENT_OUTPUT_TAIL_CHARS);
  const errorMessage = result.ok ? null : friendlyAgentError(`${outputTail}\n${errorTail}`, result.errorCode);
  emitAgent({ agent: { phase: "done", ok: result.ok, errorCode: result.errorCode, exitCode: result.exitCode, durationMs: result.durationMs, sessionId: result.sessionId, outputTail, ...(result.ok ? {} : { errorTail }), ...(errorMessage ? { errorMessage } : {}) } });
}

async function runAgent(ctx: RouteContext, prompt: string, apiKey: string, model: string | undefined, profile: z.infer<typeof agentProfileSchema>): Promise<void> {
  const { deps, res, session } = ctx;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const abort = new AbortController();
  abortOnDisconnect(res, abort);
  session.agentBusy = true;
  const emitAgent = createAgentEmitter(res);
  try {
    await mkdir(deps.sandboxRoot, { recursive: true });
    const openCodeModel = model ? `openrouter/${model}` : "openrouter/openrouter/free";
    const result = await deps.agentRuntime.run({
      prompt: `${AGENT_PREAMBLES[profile]}\n\nBrief: ${prompt}`,
      cwd: deps.sandboxRoot, autoApprove: true, signal: abort.signal, model: openCodeModel,
      env: { ...process.env, OPENROUTER_API_KEY: apiKey },
      onEvent: (event) => { if (!res.destroyed) emitAgent({ agentEvent: event }); },
    });
    emitAgentResult(emitAgent, result);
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
  if (key === null) {
    sendJson(res, 401, { error: "Missing X-OpenRouter-Key header" });
    return true;
  }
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

  await runAgent(ctx, parsed.data.prompt, key, parsed.data.model, parsed.data.profile ?? "build");
  return true;
}
