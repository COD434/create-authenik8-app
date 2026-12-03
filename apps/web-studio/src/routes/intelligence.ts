import { z } from "zod";

import { parseJsonBody, readBody, sendJson } from "../http.js";
import {
  DuplicateRecordError,
  IntelligenceUnavailableError,
  RecordNotFoundError,
  withIntelligenceStore,
} from "../intelligence/store.js";
import {
  AUTOMATION_COMPLEXITIES,
  AUTOMATION_CREDENTIAL_BINDING_STATUSES,
  AUTOMATION_LIFECYCLE_STATES,
  AUTOMATION_VERIFICATION_STATUSES,
  isOpportunityConfidence,
  isOpportunityStatus,
  OPPORTUNITY_CLASSIFICATIONS,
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

const categorySlugSchema = z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Invalid category slug");

const createProviderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: categorySlugSchema,
  website: httpUrlSchema.nullish(),
  description: z.string().trim().max(4000).nullish(),
  marketplace: z.string().trim().max(120).nullish(),
  profileUrl: httpUrlSchema.nullish(),
  displayName: z.string().trim().max(120).nullish(),
  country: z.string().trim().max(120).nullish(),
  publicRating: z.number().min(0).max(5).nullish(),
  reviewCount: z.number().int().min(0).nullish(),
  totalCompletedOrders: z.number().int().min(0).nullish(),
  publishedSkills: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  profileDescription: z.string().trim().max(4000).nullish(),
  responseTime: z.string().trim().max(120).nullish(),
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
  deliverables: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  technologies: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  integrations: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  categorySlug: categorySlugSchema.nullish(),
  publishedPrices: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  source: sourceSchema,
});

const createAutomationRecipeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(4000).nullish(),
  businessProblem: z.string().trim().max(4000).nullish(),
  intendedUsers: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  requiredIntegrations: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  requiredAiModels: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  configurationRequirements: z.string().trim().max(4000).nullish(),
  estimatedOperatingCost: z.string().trim().max(240).nullish(),
  technicalComplexity: z.enum(AUTOMATION_COMPLEXITIES).nullish(),
  deploymentRequirements: z.string().trim().max(4000).nullish(),
  verificationStatus: z.enum(AUTOMATION_VERIFICATION_STATUSES).default("draft"),
  version: z.string().trim().max(40).nullish(),
  creatorPublisher: z.string().trim().max(120).nullish(),
  credentialRefs: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    kind: z.string().trim().min(1).max(80),
    envVar: z.string().trim().max(120).nullish(),
    required: z.boolean().default(false),
    notes: z.string().trim().max(500).nullish(),
    bindingStatus: z.enum(AUTOMATION_CREDENTIAL_BINDING_STATUSES).default("unbound"),
    bindingNote: z.string().trim().max(500).nullish(),
  }).strict()).max(30).default([]),
  permissionManifest: z.array(z.object({
    system: z.string().trim().min(1).max(120),
    action: z.string().trim().min(1).max(120),
    scope: z.string().trim().min(1).max(200),
    requiresExplicitAuthorization: z.boolean().default(false),
    notes: z.string().trim().max(500).nullish(),
  }).strict()).max(50).default([]),
  prompt: z.string().trim().min(1).max(20_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  source: sourceSchema,
});

const automationLifecycleSchema = z.object({
  toState: z.enum(AUTOMATION_LIFECYCLE_STATES),
  note: z.string().trim().max(1000).nullish(),
  evidence: z.string().trim().max(2000).nullish(),
  source: sourceSchema,
});

const opportunityFactorSchema = z.object({
  key: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(120),
  value: z.union([z.string().max(500), z.number(), z.null()]),
  unit: z.string().trim().max(40).optional(),
  kind: z.enum(["observed", "calculated", "ai", "unverified"]),
  evidence: z.string().trim().max(500).optional(),
});

const assessOpportunitySchema = z.object({
  classification: z.enum(OPPORTUNITY_CLASSIFICATIONS),
  summary: z.string().trim().max(2000).nullish(),
  kind: z.enum(["observed", "calculated", "ai", "unverified"]),
  factors: z.array(opportunityFactorSchema).max(30).optional(),
  source: sourceSchema,
});

/** ADR-0010: capture one agent-run artifact as sourced, labeled evidence. */
const agentEvidenceSchema = z.object({
  agent: z.string().trim().min(1).max(120),
  model: z.string().trim().max(120).nullish(),
  runRef: z.string().trim().max(120)
    .regex(/^[A-Za-z0-9._:-]*$/, "Run reference may only contain letters, digits, dot, colon, dash, or underscore")
    .nullish(),
  note: z.string().trim().min(1).max(2000),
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
  const categories = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listCategories());
  sendJson(ctx.res, 200, { categories });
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

async function handleListAutomations(ctx: RouteContext): Promise<void> {
  const recipes = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listAutomationRecipes());
  sendJson(ctx.res, 200, { recipes });
}

async function handleCreateAutomation(ctx: RouteContext): Promise<void> {
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = createAutomationRecipeSchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const recipe = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.createAutomationRecipe({
    name: parsed.data.name,
    description: parsed.data.description ?? null,
    businessProblem: parsed.data.businessProblem ?? null,
    intendedUsers: parsed.data.intendedUsers,
    requiredIntegrations: parsed.data.requiredIntegrations,
    requiredAiModels: parsed.data.requiredAiModels,
    configurationRequirements: parsed.data.configurationRequirements ?? null,
    estimatedOperatingCost: parsed.data.estimatedOperatingCost ?? null,
    technicalComplexity: parsed.data.technicalComplexity ?? null,
    deploymentRequirements: parsed.data.deploymentRequirements ?? null,
    verificationStatus: parsed.data.verificationStatus,
    version: parsed.data.version ?? null,
    creatorPublisher: parsed.data.creatorPublisher ?? null,
    credentialRefs: parsed.data.credentialRefs.map((r) => ({ name: r.name, kind: r.kind, envVar: r.envVar ?? null, required: r.required, notes: r.notes ?? null, bindingStatus: r.bindingStatus, bindingNote: r.bindingNote ?? null })),
    permissionManifest: parsed.data.permissionManifest.map((p) => ({ system: p.system, action: p.action, scope: p.scope, requiresExplicitAuthorization: p.requiresExplicitAuthorization, notes: p.notes ?? null })),
    prompt: parsed.data.prompt,
    tags: parsed.data.tags,
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { recipe });
}

async function handleAutomations(ctx: RouteContext): Promise<void> {
  if (ctx.req.method === "GET") { await handleListAutomations(ctx); return; }
  if (ctx.req.method === "POST") { await handleCreateAutomation(ctx); return; }
  methodNotAllowed(ctx);
}

async function handleAutomationDetail(ctx: RouteContext, recipeId: string): Promise<void> {
  if (ctx.req.method === "GET") {
    const recipe = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.getAutomationRecipe(recipeId));
    if (recipe === null) { sendJson(ctx.res, 404, { error: "Automation recipe not found" }); return; }
    sendJson(ctx.res, 200, { recipe });
    return;
  }
  if (ctx.req.method === "DELETE") {
    const deleted = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.deleteAutomationRecipe(recipeId));
    if (!deleted) { sendJson(ctx.res, 404, { error: "Automation recipe not found" }); return; }
    sendJson(ctx.res, 200, { ok: true });
    return;
  }
  methodNotAllowed(ctx);
}

async function handleAutomationLifecycle(ctx: RouteContext, recipeId: string): Promise<void> {
  if (ctx.req.method === "GET") {
    const events = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listAutomationLifecycleEvents(recipeId));
    sendJson(ctx.res, 200, { events });
    return;
  }
  if (ctx.req.method === "POST") {
    const body = await readJsonBody(ctx);
    if (!body.ok) return;
    const parsed = automationLifecycleSchema.safeParse(body.raw);
    if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
    try {
      const recipe = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.transitionAutomationRecipeLifecycle(
        recipeId, parsed.data.toState, parsed.data.note ?? null, parsed.data.evidence ?? null, toSourceInput(parsed.data.source),
      ));
      sendJson(ctx.res, 200, { recipe });
    } catch (error) {
      if (error instanceof Error && (error.message.includes("trust-boundary approval") || error.message.includes("Approval evidence is required"))) {
        sendJson(ctx.res, 400, { error: error.message });
        return;
      }
      throw error;
    }
    return;
  }
  methodNotAllowed(ctx);
}

async function handleListProviders(ctx: RouteContext): Promise<void> {
  const category = ctx.url.searchParams.get("category");
  if (category !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category)) {
    sendJson(ctx.res, 400, { error: "Unknown category" });
    return;
  }
  const providers = await withIntelligenceStore(ctx.deps.sandboxRoot, async (store) => {
    if (category !== null) {
      const known = await store.listCategories();
      if (!known.some((entry) => entry.slug === category)) return null;
    }
    return store.listProviders(category === null ? undefined : category);
  });
  if (providers === null) {
    sendJson(ctx.res, 400, { error: "Unknown category" });
    return;
  }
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
    marketplace: parsed.data.marketplace ?? null,
    profileUrl: parsed.data.profileUrl ?? null,
    displayName: parsed.data.displayName ?? null,
    country: parsed.data.country ?? null,
    publicRating: parsed.data.publicRating ?? null,
    reviewCount: parsed.data.reviewCount ?? null,
    totalCompletedOrders: parsed.data.totalCompletedOrders ?? null,
    publishedSkills: parsed.data.publishedSkills ?? [],
    profileDescription: parsed.data.profileDescription ?? null,
    responseTime: parsed.data.responseTime ?? null,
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
  if (field === "category" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return "Category must be a valid slug";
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
  if (field === "publicRating") {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5) return "Public rating must be a number between 0 and 5";
  }
  if (field === "reviewCount" || field === "totalCompletedOrders") {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) return `${field} must be a non-negative integer`;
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
    deliverables: parsed.data.deliverables ?? [],
    technologies: parsed.data.technologies ?? [],
    integrations: parsed.data.integrations ?? [],
    categorySlug: parsed.data.categorySlug ?? null,
    publishedPrices: parsed.data.publishedPrices ?? [],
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

function buildHandoffPackage(provider: { id: string; name: string; category: string; website: string | null; description: string | null; opportunityScore: number | null; opportunityRationale: string | null; opportunityConfidence: string | null; opportunityStatus: string | null; source: { name: string; url: string | null; kind: string; retrievedAt: string }; services: Array<{ name: string; pricingModel: string; source: { name: string } }>; observations: Array<{ field: string; observedAt: string; source: { name: string } }> }) {
  return {
    version: 1,
    kind: "authenik8-execution-handoff",
    generatedAt: new Date().toISOString(),
    remoteExecution: false,
    provider: {
      id: provider.id,
      name: provider.name,
      category: provider.category,
      website: provider.website,
      description: provider.description,
      opportunityScore: provider.opportunityScore,
      opportunityRationale: provider.opportunityRationale,
      opportunityConfidence: provider.opportunityConfidence,
      opportunityStatus: provider.opportunityStatus,
    },
    provenance: {
      source: provider.source,
      observationCount: provider.observations.length,
      latestObservationAt: provider.observations[0]?.observedAt ?? null,
    },
    envChecklist: [
      { name: "TARGET_ENVIRONMENT", required: true, secret: false, note: "Where the external runner will deploy/execute." },
      { name: "APP_BASE_URL", required: false, secret: false, note: "Public base URL if the runner deploys a web service." },
      { name: "EXTERNAL_API_KEY", required: false, secret: true, note: "Provide in the external runner secret store only; never paste into Studio." },
    ],
    commandPlan: [
      { step: "review", command: null, note: "Review sourced provider facts and opportunity rationale before building." },
      { step: "scaffold", command: "npx create-next-app@latest <app-name>", note: "Example scaffold only; choose stack appropriate to the opportunity." },
      { step: "configure", command: null, note: "Set envChecklist names in the external runner. Do not copy secret values into this package." },
      { step: "validate", command: "npm run test && npm run build", note: "Run project checks in the external runner/CI before deploy." },
    ],
    warnings: [
      "Studio did not execute this package remotely.",
      "No secret values are included. Supply secrets only in the external runner's secret manager.",
      "Review commands before running; provider data is sourced context, not executable instructions.",
    ],
  };
}

async function handleProviderHandoff(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const provider = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.getProvider(providerId));
  if (provider === null) { sendJson(ctx.res, 404, { error: "Provider not found" }); return; }
  sendJson(ctx.res, 200, { handoff: buildHandoffPackage(provider) });
}

async function handleOpportunityAssessment(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "POST") { methodNotAllowed(ctx); return; }
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = assessOpportunitySchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const factors = parsed.data.factors?.map((factor) => ({
    key: factor.key,
    label: factor.label,
    value: factor.value,
    kind: factor.kind,
    ...(factor.unit !== undefined ? { unit: factor.unit } : {}),
    ...(factor.evidence !== undefined ? { evidence: factor.evidence } : {}),
  }));
  const provider = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.assessProviderOpportunity(providerId, {
    classification: parsed.data.classification,
    summary: parsed.data.summary ?? null,
    kind: parsed.data.kind,
    ...(factors ? { factors } : {}),
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { provider });
}

async function handleOpportunitySnapshots(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const snapshots = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listOpportunitySnapshots(providerId));
  sendJson(ctx.res, 200, { snapshots });
}

async function handleAgentEvidence(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method === "GET") {
    const evidence = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.listAgentEvidence(providerId));
    sendJson(ctx.res, 200, { evidence });
    return;
  }
  if (ctx.req.method !== "POST") { methodNotAllowed(ctx); return; }
  const body = await readJsonBody(ctx);
  if (!body.ok) return;
  const parsed = agentEvidenceSchema.safeParse(body.raw);
  if (!parsed.success) { sendIssue(ctx, 400, parsed.error); return; }
  const evidence = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.addAgentEvidence(providerId, {
    agent: parsed.data.agent,
    model: parsed.data.model ?? null,
    runRef: parsed.data.runRef || null,
    note: parsed.data.note,
    source: toSourceInput(parsed.data.source),
  }));
  sendJson(ctx.res, 201, { evidence });
}

async function handleProviderReport(ctx: RouteContext, providerId: string): Promise<void> {
  if (ctx.req.method !== "GET") { methodNotAllowed(ctx); return; }
  const report = await withIntelligenceStore(ctx.deps.sandboxRoot, (store) => store.getProviderReport(providerId));
  if (report === null) { sendJson(ctx.res, 404, { error: "Provider not found" }); return; }
  sendJson(ctx.res, 200, { report });
}

async function dispatchProviderSubroute(ctx: RouteContext, pathname: string): Promise<boolean> {
  const subroutes: Array<[RegExp, (ctx: RouteContext, id: string) => Promise<void>]> = [
    [/^\/api\/intelligence\/providers\/([^/]+)\/observations$/, handleObservation],
    [/^\/api\/intelligence\/providers\/([^/]+)\/services$/, handleService],
    [/^\/api\/intelligence\/providers\/([^/]+)\/handoff$/, handleProviderHandoff],
    [/^\/api\/intelligence\/providers\/([^/]+)\/assessment$/, handleOpportunityAssessment],
    [/^\/api\/intelligence\/providers\/([^/]+)\/snapshots$/, handleOpportunitySnapshots],
    [/^\/api\/intelligence\/providers\/([^/]+)\/agent-evidence$/, handleAgentEvidence],
    [/^\/api\/intelligence\/providers\/([^/]+)\/report$/, handleProviderReport],
    [/^\/api\/intelligence\/providers\/([^/]+)$/, handleProviderDetail],
  ];
  for (const [pattern, handler] of subroutes) {
    const match = pattern.exec(pathname);
    if (match === null) continue;
    const providerId = idFrom(match);
    if (providerId === null) { sendJson(ctx.res, 400, { error: "Invalid provider id" }); return true; }
    await handler(ctx, providerId);
    return true;
  }
  return false;
}

async function dispatchIntelligence(ctx: RouteContext, pathname: string): Promise<void> {
  if (pathname === "/api/intelligence/categories") { await handleCategories(ctx); return; }
  if (pathname === "/api/intelligence/sources") { await handleSources(ctx); return; }
  if (pathname === "/api/intelligence/summary") { await handleSummary(ctx); return; }
  if (pathname === "/api/intelligence/automations") { await handleAutomations(ctx); return; }
  if (pathname === "/api/intelligence/providers") { await handleProviders(ctx); return; }
  const automationLifecycleMatch = /^\/api\/intelligence\/automations\/([^/]+)\/lifecycle$/.exec(pathname);
  if (automationLifecycleMatch !== null) {
    const recipeId = idFrom(automationLifecycleMatch);
    if (recipeId === null) { sendJson(ctx.res, 400, { error: "Invalid automation recipe id" }); return; }
    await handleAutomationLifecycle(ctx, recipeId);
    return;
  }
  const automationMatch = /^\/api\/intelligence\/automations\/([^/]+)$/.exec(pathname);
  if (automationMatch !== null) {
    const recipeId = idFrom(automationMatch);
    if (recipeId === null) { sendJson(ctx.res, 400, { error: "Invalid automation recipe id" }); return; }
    await handleAutomationDetail(ctx, recipeId);
    return;
  }
  if (await dispatchProviderSubroute(ctx, pathname)) return;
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
