import { z } from "zod";

import { parseJsonBody, readBody, sendJson } from "../http.js";
import {
  DuplicateRecordError,
  IntelligenceUnavailableError,
  RecordNotFoundError,
  withIntelligenceStore,
} from "../intelligence/store.js";
import {
  isMarketCategory,
  isOpportunityConfidence,
  isOpportunityStatus,
  MARKET_CATEGORIES,
  OPPORTUNITY_CONFIDENCES,
  OPPORTUNITY_STATUSES,
  PRICING_MODELS,
  PROVIDER_OBSERVABLE_FIELDS,
  SOURCE_KINDS,
  type SourceInput,
  type SourceKind,
} from "../intelligence/types.js";
import type { RouteContext } from "../studio-types.js";

/**
 * Market Intelligence API (Phase 1, ADR-0002): discover providers, inspect
 * one with its services and observations, and capture records by hand.
 *
 * Every write requires a source object — Studio does not scrape, and a record
 * that cannot say where it came from is rejected here rather than stored.
 * The local mutation guard in `handle()` already applies to these POSTs.
 */

const RECORD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** Only http(s) links become hrefs in the UI, so a javascript: URL is refused. */
const httpUrlSchema = z.string().trim().max(500).refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, "Must be an http(s) URL");

const sourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  name: z.string().trim().min(1).max(120),
  url: httpUrlSchema.nullish(),
});

const createProviderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(MARKET_CATEGORIES),
  website: httpUrlSchema.nullish(),
  description: z.string().trim().max(4000).nullish(),
  source: sourceSchema,
});

const observationSchema = z.object({
  field: z.enum(PROVIDER_OBSERVABLE_FIELDS),
  value: z.string().trim().min(1).max(4000),
  source: sourceSchema,
});

const createServiceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(4000).nullish(),
  pricingModel: z.enum(PRICING_MODELS),
  priceNote: z.string().trim().max(1000).nullish(),
  url: httpUrlSchema.nullish(),
  source: sourceSchema,
});

type BodyRead = { ok: true; raw: unknown } | { ok: false };

/** Read and parse the body, sending the failure itself when it is unusable. */
async function readJsonBody(ctx: RouteContext): Promise<BodyRead> {
  const body = await readBody(ctx.req);
  if (body === null) {
    sendJson(ctx.res, 413, { error: "Request body too large" });
    return { ok: false };
  }
  const raw = parseJsonBody(body);
  if (raw === undefined) {
    sendJson(ctx.res, 400, { error: "Invalid JSON body" });
    return { ok: false };
  }
  return { ok: true, raw };
}

function sendIssue(ctx: RouteContext, status: number, error: z.ZodError): void {
  const first = error.issues[0];
  const detail = first === undefined
    ? "Invalid request body"
    : first.path.length > 0
      ? `${first.path.join(".")}: ${first.message}`
      : first.message;
  sendJson(ctx.res, status, { error: detail });
}

/** Store failures map to wire statuses; anything else keeps climbing to 500. */
function sendStoreError(ctx: RouteContext, error: unknown): void {
  if (error instanceof IntelligenceUnavailableError) {
    sendJson(ctx.res, 503, { error: error.message });
    return;
  }
  if (error instanceof RecordNotFoundError) {
    sendJson(ctx.res, 404, { error: error.message });
    return;
  }
  if (error instanceof DuplicateRecordError) {
    sendJson(ctx.res, 409, { error: error.message });
    return;
  }
  throw error;
}

function idFrom(match: RegExpExecArray): string | null {
  const id = match[1] ?? "";
  return RECORD_ID_PATTERN.test(id) ? id : null;
}

function toSourceInput(input: { kind: SourceKind; name: string; url?: string | null | undefined }): SourceInput {
  return { kind: input.kind, name: input.name, url: input.url ?? null };
}

function methodNotAllowed(ctx: RouteContext): void {
  sendJson(ctx.res, 405, { error: "Method not allowed" });
}

async function handleCategories(ctx: RouteContext): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  sendJson(ctx.res, 200, { categories: MARKET_CATEGORIES });
}

async function handleSources(ctx: RouteContext): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const sources = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listSources());
  sendJson(ctx.res, 200, { sources });
}

async function handleSummary(ctx: RouteContext): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const summary = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.getWorkspaceSummary());
  sendJson(ctx.res, 200, { summary });
}

async function handleListProviders(ctx: RouteContext): Promise<void> {
  const category = ctx.url.searchParams.get("category");
  if (category !== null && !isMarketCategory(category)) {
    sendJson(ctx.res, 400, { error: "Unknown category" });
    return;
  }
  const providers = await withIntelligenceStore(
    ctx.deps.sandboxRoot,
    (store) => store.listProviders(category === null ? undefined : category),
  );
  sendJson(ctx.res, 200, { providers });
}

async function handleCreateProvider(ctx: RouteContext): Promise<void> {
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = createProviderSchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const provider = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.createProvider({
    name: parsed.data.name,
    category: parsed.data.category,
    website: parsed.data.website ?? null,
    description: parsed.data.description ?? null,
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { provider });
}

async function handleProviders(ctx: RouteContext): Promise<void> {
  if (ctx.req.method === "GET") { await handleListProviders(ctx); return; }
  if (ctx.req.method === "POST") { await handleCreateProvider(ctx); return; }
  methodNotAllowed(ctx);
}

function validateObservationValue(field: string, value: string): string | null {
  if (field === "category" && !isMarketCategory(value)) return "Category must be one of the known categories";
  if (field === "opportunityConfidence" && !isOpportunityConfidence(value)) {
    return `Confidence must be one of: ${OPPORTUNITY_CONFIDENCES.join(", ")}`;
  }
  if (field === "opportunityStatus" && !isOpportunityStatus(value)) {
    return `Status must be one of: ${OPPORTUNITY_STATUSES.join(", ")}`;
  }
  if (field === "opportunityScore") {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) return "Score must be an integer between 0 and 100";
  }
  return null;
}

async function handleObservation(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "POST") { methodNotAllowed(ctx); return; }
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = observationSchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const valueError = validateObservationValue(parsed.data.field, parsed.data.value);
  if (valueError !== null) { sendJson(ctx.res, 400, { error: valueError }); return; }
  const provider = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.recordProviderObservation(providerId, {
    field: parsed.data.field,
    value: parsed.data.value,
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { provider });
}

async function handleService(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "POST") { methodNotAllowed(ctx); return; }
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = createServiceSchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const service = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.createService(providerId, {
    name: parsed.data.name,
    description: parsed.data.description ?? null,
    pricingModel: parsed.data.pricingModel,
    priceNote: parsed.data.priceNote ?? null,
    url: parsed.data.url ?? null,
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { service });
}

async function handleProviderDetail(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const provider = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.getProvider(providerId));
  if (provider === null) { sendJson(ctx.res, 404, { error: "Provider not found" }); return; }
  sendJson(ctx.res, 200, { provider });
}

async function dispatchIntelligence(ctx: RouteContext, pathname: string): Promise<void> {
  if (pathname === "/api/intelligence/categories") { await handleCategories(ctx); return; }
  if (pathname === "/api/intelligence/sources") { await handleSources(ctx); return; }
  if (pathname === "/api/intelligence/summary") { await handleSummary(ctx); return; }
  if (pathname === "/api/intelligence/providers") { await handleProviders(ctx); return; }

  const observationMatch = /^\/api\/intelligence\/providers\/([^/]+)\/observations$/.exec(pathname);
  if (observationMatch !== null) {
    const providerId = idFrom(observationMatch);
    if (providerId === null) { sendJson(ctx.res, 400, { error: "Invalid provider id" }); return; }
    await handleObservation(ctx, providerId);
    return;
  }

  const serviceMatch = /^\/api\/intelligence\/providers\/([^/]+)\/services$/.exec(pathname);
  if (serviceMatch !== null) {
    const providerId = idFrom(serviceMatch);
    if (providerId === null) { sendJson(ctx.res, 400, { error: "Invalid provider id" }); return; }
    await handleService(ctx, providerId);
    return;
  }

  const providerMatch = /^\/api\/intelligence\/providers\/([^/]+)$/.exec(pathname);
  if (providerMatch !== null) {
    const providerId = idFrom(providerMatch);
    if (providerId === null) { sendJson(ctx.res, 400, { error: "Invalid provider id" }); return; }
    await handleProviderDetail(ctx, providerId);
    return;
  }

  sendJson(ctx.res, 404, { error: "Not found" });
}

export async function handleIntelligenceRoutes(ctx: RouteContext): Promise<boolean> {
  const { pathname } = ctx.url;
  if (pathname !== "/api/intelligence" && !pathname.startsWith("/api/intelligence/")) return false;
  try {
    await dispatchIntelligence(ctx, pathname);
  } catch (error) {
    sendStoreError(ctx, error);
  }
  return true;
}
