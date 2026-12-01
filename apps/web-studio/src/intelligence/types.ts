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

/** Phase 5: reusable local automation recipe (no background execution). */
export type AutomationRecipe = {
  id: string;
  name: string;
  description: string | null;
  prompt: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  source: MarketSource;
};

export type AutomationRecipeInput = {
  name: string;
  description: string | null;
  prompt: string;
  tags: string[];
  source: SourceInput;
};
