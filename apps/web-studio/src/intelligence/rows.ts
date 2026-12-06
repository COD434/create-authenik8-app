import {
  isOpportunityClassification,
  isOpportunityConfidence,
  isOpportunityStatus,
  isPricingModel,
  type AgentEvidence,
  type AutomationCredentialRef,
  type AutomationLifecycleEvent,
  type AutomationLifecycleState,
  type AutomationPermissionManifestEntry,
  type AutomationRecipe,
  type AutomationTechnicalComplexity,
  type AutomationVerificationStatus,
  type MarketCategory,
  type MarketSource,
  type Observation,
  type OpportunityClassification,
  type OpportunityConfidence,
  type OpportunityFactor,
  type OpportunityStatus,
  type PricingModel,
  type ProviderSummary,
  type Service,
  type SourceKind,
} from "./types.js";

/**
 * Raw SQLite row decoding: typed column readers and row -> domain mappers.
 *
 * Pure functions over plain records - no driver, no prepared statements, no
 * I/O - so `store.ts` remains the only module that touches the database
 * (ADR-0002). Every mapper tolerates a missing or wrongly typed column the
 * same way the store always has: readers fall back to a safe default and
 * enum readers throw on an unknown stored value.
 */

export type Row = Record<string, unknown>;

export function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function nullableText(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function int(row: Row, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : 0;
}

export function nullableInt(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export function nullableReal(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function toSourceKind(value: string): SourceKind {
  if (value === "manual" || value === "feed") return value;
  throw new Error(`Unknown market source kind in database: ${value}`);
}

export function toMarketCategory(value: string): MarketCategory {
  return value;
}

function toPricingModel(value: string): PricingModel {
  if (isPricingModel(value)) return value;
  throw new Error(`Unknown pricing model in database: ${value}`);
}

export function toOpportunityConfidence(value: string | null): OpportunityConfidence | null {
  if (value === null) return null;
  if (isOpportunityConfidence(value)) return value;
  throw new Error(`Unknown opportunity confidence in database: ${value}`);
}

export function toOpportunityStatus(value: string | null): OpportunityStatus | null {
  if (value === null) return null;
  if (isOpportunityStatus(value)) return value;
  throw new Error(`Unknown opportunity status in database: ${value}`);
}

export function toOpportunityClassification(value: string | null): OpportunityClassification | null {
  if (value === null) return null;
  if (isOpportunityClassification(value)) return value;
  throw new Error(`Unknown opportunity classification in database: ${value}`);
}

export function toOpportunityFactors(value: string | null): OpportunityFactor[] {
  if (value === null) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const key = typeof entry.key === "string" ? entry.key : "";
      const label = typeof entry.label === "string" ? entry.label : "";
      const kind = entry.kind === "observed" || entry.kind === "calculated" || entry.kind === "ai" || entry.kind === "unverified" ? entry.kind : "unverified";
      if (key.length === 0 || label.length === 0) return [];
      const valueField = typeof entry.value === "string" || typeof entry.value === "number" || entry.value === null ? entry.value : null;
      const unit = typeof entry.unit === "string" ? entry.unit : undefined;
      const evidence = typeof entry.evidence === "string" ? entry.evidence : undefined;
      return [{ key, label, value: valueField, ...(unit ? { unit } : {}), kind, ...(evidence ? { evidence } : {}) }];
    });
  } catch {
    return [];
  }
}

export function toSource(row: Row): MarketSource {
  return {
    id: text(row, "source_id"),
    kind: toSourceKind(text(row, "source_kind")),
    name: text(row, "source_name"),
    url: nullableText(row, "source_url"),
    retrievedAt: text(row, "source_retrieved_at"),
  };
}

export function toProviderSummary(row: Row): ProviderSummary {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    category: toMarketCategory(text(row, "category")),
    website: nullableText(row, "website"),
    description: nullableText(row, "description"),
    marketplace: nullableText(row, "marketplace"),
    profileUrl: nullableText(row, "profile_url"),
    displayName: nullableText(row, "display_name"),
    country: nullableText(row, "country"),
    publicRating: nullableReal(row, "public_rating"),
    reviewCount: nullableInt(row, "review_count"),
    totalCompletedOrders: nullableInt(row, "total_completed_orders"),
    publishedSkills: toStringArray(text(row, "published_skills_json")),
    profileDescription: nullableText(row, "profile_description"),
    responseTime: nullableText(row, "response_time"),
    opportunityScore: nullableInt(row, "opportunity_score"),
    opportunityRationale: nullableText(row, "opportunity_rationale"),
    opportunityConfidence: toOpportunityConfidence(nullableText(row, "opportunity_confidence")),
    opportunityStatus: toOpportunityStatus(nullableText(row, "opportunity_status")),
    opportunityClassification: toOpportunityClassification(nullableText(row, "opportunity_classification")),
    opportunityFactors: toOpportunityFactors(nullableText(row, "opportunity_factors_json")),
    opportunityAssessedAt: nullableText(row, "opportunity_assessed_at"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    lastObservedAt: text(row, "last_observed_at"),
    serviceCount: int(row, "service_count"),
    source: toSource(row),
  };
}

function toStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  } catch {
    return [];
  }
}

export function toService(row: Row): Service {
  return {
    id: text(row, "id"),
    providerId: text(row, "provider_id"),
    name: text(row, "name"),
    description: nullableText(row, "description"),
    pricingModel: toPricingModel(text(row, "pricing_model")),
    priceNote: nullableText(row, "price_note"),
    url: nullableText(row, "url"),
    deliverables: toStringArray(text(row, "deliverables_json")),
    technologies: toStringArray(text(row, "technologies_json")),
    integrations: toStringArray(text(row, "integrations_json")),
    categorySlug: nullableText(row, "category_slug"),
    publishedPrices: toStringArray(text(row, "published_prices_json")),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    source: toSource(row),
  };
}

export function toObservation(row: Row, subjectType: Observation["subjectType"], subjectId: string): Observation {
  return {
    id: text(row, "id"),
    subjectType,
    subjectId,
    field: text(row, "field"),
    value: text(row, "value"),
    observedAt: text(row, "observed_at"),
    source: toSource(row),
  };
}

function toTags(value: string): string[] {
  return toStringArray(value);
}

function toAutomationComplexity(value: string | null): AutomationTechnicalComplexity | null {
  if (value === "low" || value === "medium" || value === "high") return value;
  return null;
}

function toAutomationVerificationStatus(value: string): AutomationVerificationStatus {
  if (value === "reviewed" || value === "verified") return value;
  return "draft";
}

export function toAutomationLifecycleState(value: string): AutomationLifecycleState {
  if (value === "CONFIGURATION" || value === "TESTING" || value === "APPROVED" || value === "ACTIVE" || value === "MONITORING") return value;
  return "DRAFT";
}

function toCredentialBindingStatus(value: unknown): "unbound" | "bound" | "attested" {
  if (value === "bound" || value === "attested") return value;
  return "unbound";
}

function toCredentialRefs(value: string): AutomationCredentialRef[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const kind = typeof entry.kind === "string" ? entry.kind.trim() : "";
      if (!name || !kind) return [];
      const envVar = typeof entry.envVar === "string" ? entry.envVar.trim() : null;
      const notes = typeof entry.notes === "string" ? entry.notes.trim() : null;
      const bindingNote = typeof (entry as { bindingNote?: unknown }).bindingNote === "string" ? ((entry as { bindingNote?: string }).bindingNote ?? "").trim() : null;
      return [{ name, kind, envVar: envVar || null, required: entry.required === true, notes: notes || null, bindingStatus: toCredentialBindingStatus((entry as { bindingStatus?: unknown }).bindingStatus), bindingNote: bindingNote || null }];
    });
  } catch { return []; }
}

function toPermissionManifest(value: string): AutomationPermissionManifestEntry[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const system = typeof entry.system === "string" ? entry.system.trim() : "";
      const action = typeof entry.action === "string" ? entry.action.trim() : "";
      const scope = typeof entry.scope === "string" ? entry.scope.trim() : "";
      if (!system || !action || !scope) return [];
      const notes = typeof entry.notes === "string" ? entry.notes.trim() : null;
      return [{ system, action, scope, requiresExplicitAuthorization: entry.requiresExplicitAuthorization === true, notes: notes || null }];
    });
  } catch { return []; }
}

export function toAutomationRecipe(row: Row): AutomationRecipe {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    description: nullableText(row, "description"),
    businessProblem: nullableText(row, "business_problem"),
    intendedUsers: toStringArray(text(row, "intended_users_json")),
    requiredIntegrations: toStringArray(text(row, "required_integrations_json")),
    requiredAiModels: toStringArray(text(row, "required_ai_models_json")),
    configurationRequirements: nullableText(row, "configuration_requirements"),
    estimatedOperatingCost: nullableText(row, "estimated_operating_cost"),
    technicalComplexity: toAutomationComplexity(nullableText(row, "technical_complexity")),
    deploymentRequirements: nullableText(row, "deployment_requirements"),
    verificationStatus: toAutomationVerificationStatus(text(row, "verification_status")),
    version: text(row, "version"),
    creatorPublisher: nullableText(row, "creator_publisher"),
    lifecycleState: toAutomationLifecycleState(text(row, "lifecycle_state")),
    credentialRefs: toCredentialRefs(text(row, "credential_refs_json")),
    permissionManifest: toPermissionManifest(text(row, "permission_manifest_json")),
    prompt: text(row, "prompt"),
    tags: toTags(text(row, "tags_json")),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    source: toSource(row),
  };
}

export function toLifecycleEvent(row: Row): AutomationLifecycleEvent {
  const fromRaw = nullableText(row, "from_state");
  return {
    id: text(row, "id"),
    recipeId: text(row, "recipe_id"),
    fromState: fromRaw ? toAutomationLifecycleState(fromRaw) : null,
    toState: toAutomationLifecycleState(text(row, "to_state")),
    note: nullableText(row, "note"),
    evidence: nullableText(row, "evidence"),
    createdAt: text(row, "created_at"),
    source: toSource(row),
  };
}

/** ADR-0010: the kind is assigned here, never read from the row. */
export function toAgentEvidence(row: Row): AgentEvidence {
  return {
    id: text(row, "id"),
    providerId: text(row, "provider_id"),
    agent: text(row, "agent"),
    model: nullableText(row, "model"),
    runRef: nullableText(row, "run_ref"),
    note: text(row, "note"),
    kind: "ai",
    source: toSource(row),
    createdAt: text(row, "created_at"),
  };
}
