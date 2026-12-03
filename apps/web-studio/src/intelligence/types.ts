/**
 * Market Intelligence domain types (ADR-0002, Phase 1+2).
 *
 * Provenance is part of the model, not an afterthought: a provider or service
 * that cannot say where it came from is not representable here. Studio never
 * scrapes — sources are captured by hand (or, later, by permitted feeds).
 */

/**
 * Seeded spec categories (ADR-0006). Categories are extensible in the database;
 * the API returns the live list. These defaults seed the DB and provide labels.
 */
export const DEFAULT_MARKET_CATEGORIES = [
  "business-workflow-automation",
  "ai-agents-and-chatbots",
  "crm-and-sales-automation",
  "marketing-automation",
  "data-and-research-automation",
  "custom-ai-applications",
] as const;

export type MarketCategory = string;

export type MarketCategoryInfo = {
  slug: string;
  name: string;
  description: string | null;
  sortOrder: number;
};

/** How a service is priced, as a constrained string (A8-DATA-10). */
export const PRICING_MODELS = [
  "free",
  "freemium",
  "usage-based",
  "subscription",
  "contact-sales",
  "unknown",
] as const;

export type PricingModel = (typeof PRICING_MODELS)[number];

/** `manual` = typed in by the user; `feed` = a permitted integration. */
export const SOURCE_KINDS = ["manual", "feed"] as const;

export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Phase 2: how confident the opportunity assessment is. */
export const OPPORTUNITY_CONFIDENCES = ["low", "medium", "high"] as const;

export type OpportunityConfidence = (typeof OPPORTUNITY_CONFIDENCES)[number];

/** Phase 2: where a provider sits in the opportunity pipeline. */
export const OPPORTUNITY_STATUSES = ["unscored", "watching", "qualified", "pursuing", "parked"] as const;

export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

/** Spec v2: evidence-based opportunity classification. */
export const OPPORTUNITY_CLASSIFICATIONS = ["ESTABLISHED", "EMERGING", "UNDERSERVED", "COMMODITISED", "UNCLASSIFIED"] as const;

export type OpportunityClassification = (typeof OPPORTUNITY_CLASSIFICATIONS)[number];

export type OpportunityFactorKind = "observed" | "calculated" | "ai" | "unverified";

export type OpportunityFactor = {
  key: string;
  label: string;
  value: string | number | null;
  unit?: string;
  kind: OpportunityFactorKind;
  evidence?: string;
};

export type OpportunitySnapshot = {
  id: string;
  providerId: string;
  classification: OpportunityClassification | null;
  score: number | null;
  confidence: OpportunityConfidence | null;
  status: OpportunityStatus | null;
  factors: OpportunityFactor[];
  summary: string | null;
  kind: OpportunityFactorKind;
  source: MarketSource;
  createdAt: string;
};

/**
 * Step 5 / ADR-0010: verbatim output from an agent run, captured as evidence.
 * `kind` is the literal "ai" set by the row decoder - agent output is model
 * output, and nothing stored or sent by a client may relabel it as observed
 * fact. `runRef` is an opaque reference (session or run id), never a path.
 */
export type AgentEvidence = {
  id: string;
  providerId: string;
  agent: string;
  model: string | null;
  runRef: string | null;
  note: string;
  kind: "ai";
  source: MarketSource;
  createdAt: string;
};

export type AgentEvidenceInput = {
  agent: string;
  model: string | null;
  runRef: string | null;
  note: string;
  source: SourceInput;
};

/**
 * Provider fields an observation may update. Each entry has a fixed prepared
 * statement in the store, so no identifier is ever built from input.
 */
export const PROVIDER_OBSERVABLE_FIELDS = [
  "category",
  "website",
  "description",
  "marketplace",
  "profileUrl",
  "displayName",
  "country",
  "publicRating",
  "reviewCount",
  "totalCompletedOrders",
  "profileDescription",
  "responseTime",
  "opportunityScore",
  "opportunityRationale",
  "opportunityConfidence",
  "opportunityStatus",
] as const;

export type ProviderObservableField = (typeof PROVIDER_OBSERVABLE_FIELDS)[number];

export function isMarketCategory(value: string): value is MarketCategory {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function isPricingModel(value: string): value is PricingModel {
  return (PRICING_MODELS as readonly string[]).includes(value);
}

export function isOpportunityConfidence(value: string): value is OpportunityConfidence {
  return (OPPORTUNITY_CONFIDENCES as readonly string[]).includes(value);
}

export function isOpportunityStatus(value: string): value is OpportunityStatus {
  return (OPPORTUNITY_STATUSES as readonly string[]).includes(value);
}

export function isOpportunityClassification(value: string): value is OpportunityClassification {
  return (OPPORTUNITY_CLASSIFICATIONS as readonly string[]).includes(value);
}

/** Where a record came from. Every stored record references one of these. */
export type MarketSource = {
  id: string;
  kind: SourceKind;
  name: string;
  url: string | null;
  /** UTC ISO-8601 instant this source was last captured from. */
  retrievedAt: string;
};

export type ProviderSummary = {
  id: string;
  name: string;
  category: MarketCategory;
  website: string | null;
  description: string | null;
  marketplace: string | null;
  profileUrl: string | null;
  displayName: string | null;
  country: string | null;
  publicRating: number | null;
  reviewCount: number | null;
  totalCompletedOrders: number | null;
  publishedSkills: string[];
  profileDescription: string | null;
  responseTime: string | null;
  /** Phase 2 opportunity assessment (all nullable until scored). */
  opportunityScore: number | null;
  opportunityRationale: string | null;
  opportunityConfidence: OpportunityConfidence | null;
  opportunityStatus: OpportunityStatus | null;
  opportunityClassification: OpportunityClassification | null;
  opportunityFactors: OpportunityFactor[];
  opportunityAssessedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** UTC ISO-8601 instant of the newest observation on this provider. */
  lastObservedAt: string;
  serviceCount: number;
  /** The record's own source: what was consulted when it was captured. */
  source: MarketSource;
};

export type Service = {
  id: string;
  providerId: string;
  name: string;
  description: string | null;
  pricingModel: PricingModel;
  priceNote: string | null;
  url: string | null;
  deliverables: string[];
  technologies: string[];
  integrations: string[];
  categorySlug: string | null;
  publishedPrices: string[];
  createdAt: string;
  updatedAt: string;
  source: MarketSource;
};

/** One recorded field value, with the source that reported it. */
export type Observation = {
  id: string;
  subjectType: "provider" | "service";
  subjectId: string;
  field: string;
  value: string;
  /** UTC ISO-8601 instant the value was observed. */
  observedAt: string;
  source: MarketSource;
};

export type ProviderDetail = ProviderSummary & {
  services: Service[];
  observations: Observation[];
};

/** Caller-supplied capture data. The store attaches ids and timestamps. */
export type SourceInput = {
  kind: SourceKind;
  name: string;
  url: string | null;
};

export type ProviderInput = {
  name: string;
  category: MarketCategory;
  website: string | null;
  description: string | null;
  marketplace?: string | null;
  profileUrl?: string | null;
  displayName?: string | null;
  country?: string | null;
  publicRating?: number | null;
  reviewCount?: number | null;
  totalCompletedOrders?: number | null;
  publishedSkills?: string[];
  profileDescription?: string | null;
  responseTime?: string | null;
  source: SourceInput;
};

export type ServiceInput = {
  name: string;
  description: string | null;
  pricingModel: PricingModel;
  priceNote: string | null;
  url: string | null;
  deliverables?: string[];
  technologies?: string[];
  integrations?: string[];
  categorySlug?: string | null;
  publishedPrices?: string[];
  source: SourceInput;
};

export type ObservationInput = {
  field: ProviderObservableField;
  value: string;
  source: SourceInput;
};

/** Phase 4: read-only workspace aggregate computed from captured intelligence. */
export type WorkspaceSummary = {
  providerCount: number;
  serviceCount: number;
  scoredCount: number;
  averageScore: number | null;
  byCategory: Array<{ category: MarketCategory; count: number }>;
  byStatus: Array<{ status: OpportunityStatus | "unscored"; count: number }>;
  topOpportunities: ProviderSummary[];
  recentObservations: Observation[];
};

/** Phase 5/8: reusable local automation recipe (no background execution). */
export const AUTOMATION_COMPLEXITIES = ["low", "medium", "high"] as const;
export type AutomationTechnicalComplexity = (typeof AUTOMATION_COMPLEXITIES)[number];

export const AUTOMATION_VERIFICATION_STATUSES = ["draft", "reviewed", "verified"] as const;
export type AutomationVerificationStatus = (typeof AUTOMATION_VERIFICATION_STATUSES)[number];

export const AUTOMATION_LIFECYCLE_STATES = ["DRAFT", "CONFIGURATION", "TESTING", "APPROVED", "ACTIVE", "MONITORING"] as const;
export type AutomationLifecycleState = (typeof AUTOMATION_LIFECYCLE_STATES)[number];

export const AUTOMATION_CREDENTIAL_BINDING_STATUSES = ["unbound", "bound", "attested"] as const;
export type AutomationCredentialBindingStatus = (typeof AUTOMATION_CREDENTIAL_BINDING_STATUSES)[number];

/** Reference only - never stores secret values. Design-time binding status is manual/attested, no remote checks. */
export type AutomationCredentialRef = {
  name: string;
  kind: string;
  envVar: string | null;
  required: boolean;
  notes: string | null;
  bindingStatus?: AutomationCredentialBindingStatus;
  bindingNote?: string | null;
};

export type AutomationPermissionManifestEntry = {
  system: string;
  action: string;
  scope: string;
  requiresExplicitAuthorization: boolean;
  notes: string | null;
};

export type AutomationRecipe = {
  id: string;
  name: string;
  description: string | null;
  businessProblem: string | null;
  intendedUsers: string[];
  requiredIntegrations: string[];
  requiredAiModels: string[];
  configurationRequirements: string | null;
  estimatedOperatingCost: string | null;
  technicalComplexity: AutomationTechnicalComplexity | null;
  deploymentRequirements: string | null;
  verificationStatus: AutomationVerificationStatus;
  version: string;
  creatorPublisher: string | null;
  lifecycleState: AutomationLifecycleState;
  credentialRefs: AutomationCredentialRef[];
  permissionManifest: AutomationPermissionManifestEntry[];
  prompt: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  source: MarketSource;
};

export type AutomationRecipeInput = {
  name: string;
  description: string | null;
  businessProblem?: string | null;
  intendedUsers?: string[];
  requiredIntegrations?: string[];
  requiredAiModels?: string[];
  configurationRequirements?: string | null;
  estimatedOperatingCost?: string | null;
  technicalComplexity?: AutomationTechnicalComplexity | null;
  deploymentRequirements?: string | null;
  verificationStatus?: AutomationVerificationStatus;
  version?: string | null;
  creatorPublisher?: string | null;
  credentialRefs?: AutomationCredentialRef[];
  permissionManifest?: AutomationPermissionManifestEntry[];
  prompt: string;
  tags: string[];
  source: SourceInput;
};

export type AutomationLifecycleEvent = {
  id: string;
  recipeId: string;
  fromState: AutomationLifecycleState | null;
  toState: AutomationLifecycleState;
  note: string | null;
  evidence: string | null;
  createdAt: string;
  source: MarketSource;
};

export type OpportunityAssessmentInput = {
  classification: OpportunityClassification;
  summary: string | null;
  kind: OpportunityFactorKind;
  factors?: OpportunityFactor[];
  source: SourceInput;
};

export type IntelligenceReportSection = {
  title: string;
  kind: OpportunityFactorKind;
  lines: string[];
};

export type IntelligenceReport = {
  providerId: string;
  providerName: string;
  generatedAt: string;
  classification: OpportunityClassification | null;
  score: number | null;
  confidence: OpportunityConfidence | null;
  status: OpportunityStatus | null;
  summary: string;
  sections: IntelligenceReportSection[];
  sources: MarketSource[];
  caveats: string[];
};
