import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { migrate } from "./schema.js";
import {
  isOpportunityClassification,
  isOpportunityConfidence,
  isOpportunityStatus,
  isPricingModel,
  type AutomationCredentialRef,
  type AutomationLifecycleEvent,
  type AutomationLifecycleState,
  type AutomationPermissionManifestEntry,
  type AutomationRecipe,
  type AutomationRecipeInput,
  type AutomationTechnicalComplexity,
  type AutomationVerificationStatus,
  type MarketCategory,
  type MarketCategoryInfo,
  type MarketSource,
  type Observation,
  type ObservationInput,
  type IntelligenceReport,
  type IntelligenceReportSection,
  type OpportunityAssessmentInput,
  type OpportunityClassification,
  type OpportunityConfidence,
  type OpportunityFactor,
  type OpportunitySnapshot,
  type OpportunityStatus,
  type PricingModel,
  type ProviderDetail,
  type ProviderInput,
  type ProviderObservableField,
  type ProviderSummary,
  type Service,
  type ServiceInput,
  type SourceInput,
  type SourceKind,
  type WorkspaceSummary,
} from "./types.js";

/**
 * The one module that talks to the Market Intelligence SQLite file (ADR-0002).
 *
 * - the driver is `node:sqlite`, loaded lazily so a runtime without it degrades
 *   to a typed error instead of taking Studio down at boot;
 * - every statement is prepared with bound parameters, and identifiers come
 *   only from fixed statement constants (A8-DATA-07);
 * - every provider, service, and observation row stores a `source_id`, so a
 *   record without provenance cannot be written (A8-DATA-03);
 * - `withIntelligenceStore` opens, migrates, and closes per request, so no
 *   file handle outlives the call.
 */

/** Inside the sandbox, already excluded from preview, export, and publish. */
export const INTELLIGENCE_DATA_DIR = ".authenik8";
export const INTELLIGENCE_DB_FILE = "market-intelligence.db";

export class IntelligenceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntelligenceUnavailableError";
  }
}

export class RecordNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordNotFoundError";
  }
}

export class DuplicateRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DuplicateRecordError";
  }
}

export type SqliteModule = typeof import("node:sqlite");
export type SqliteImporter = () => Promise<SqliteModule>;

const defaultImporter: SqliteImporter = () => import("node:sqlite");
let importer: SqliteImporter = defaultImporter;
let loadedDriver: SqliteModule | null = null;

/** Test seam: swap the driver import to exercise the unavailable path. */
export function setSqliteImporterForTests(next: SqliteImporter | null): void {
  importer = next ?? defaultImporter;
  loadedDriver = null;
}

async function loadSqlite(): Promise<SqliteModule> {
  if (loadedDriver !== null) return loadedDriver;
  try {
    loadedDriver = await importer();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new IntelligenceUnavailableError(
      `Market Intelligence needs Node's built-in SQLite driver (node:sqlite), which this runtime did not provide: ${detail}. `
      + "Use Node 23 or newer, or start Node 22.5-22.12 with --experimental-sqlite.",
    );
  }
  return loadedDriver;
}

export type IntelligenceStore = {
  listCategories(): Promise<MarketCategoryInfo[]>;
  listProviders(category?: MarketCategory): Promise<ProviderSummary[]>;
  getProvider(id: string): Promise<ProviderDetail | null>;
  createProvider(input: ProviderInput): Promise<ProviderDetail>;
  recordProviderObservation(providerId: string, input: ObservationInput): Promise<ProviderDetail>;
  createService(providerId: string, input: ServiceInput): Promise<Service>;
  listSources(): Promise<MarketSource[]>;
  getWorkspaceSummary(): Promise<WorkspaceSummary>;
  assessProviderOpportunity(providerId: string, input: OpportunityAssessmentInput): Promise<ProviderDetail>;
  listOpportunitySnapshots(providerId: string): Promise<OpportunitySnapshot[]>;
  getProviderReport(providerId: string): Promise<IntelligenceReport | null>;
  listAutomationRecipes(): Promise<AutomationRecipe[]>;
  getAutomationRecipe(id: string): Promise<AutomationRecipe | null>;
  createAutomationRecipe(input: AutomationRecipeInput): Promise<AutomationRecipe>;
  transitionAutomationRecipeLifecycle(id: string, toState: AutomationLifecycleState, note: string | null, evidence: string | null, source: SourceInput): Promise<AutomationRecipe>;
  listAutomationLifecycleEvents(id: string): Promise<AutomationLifecycleEvent[]>;
  deleteAutomationRecipe(id: string): Promise<boolean>;
  close(): void;
};

/** Open (creating if needed), migrate, and hand back a store the caller closes. */
export async function openIntelligenceStore(sandboxRoot: string): Promise<IntelligenceStore> {
  const sqlite = await loadSqlite();
  const directory = path.join(sandboxRoot, INTELLIGENCE_DATA_DIR);
  await mkdir(directory, { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(directory, INTELLIGENCE_DB_FILE), {
    enableForeignKeyConstraints: true,
  });
  migrate(db);
  return buildStore(db);
}

/** Open, run one unit of work, and always close again (routes use this). */
export async function withIntelligenceStore<T>(
  sandboxRoot: string,
  run: (store: IntelligenceStore) => Promise<T>,
): Promise<T> {
  const store = await openIntelligenceStore(sandboxRoot);
  try {
    return await run(store);
  } finally {
    store.close();
  }
}

type Row = Record<string, unknown>;

function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function nullableText(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function int(row: Row, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : 0;
}

function nullableInt(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function nullableReal(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toSourceKind(value: string): SourceKind {
  if (value === "manual" || value === "feed") return value;
  throw new Error(`Unknown market source kind in database: ${value}`);
}

function toMarketCategory(value: string): MarketCategory {
  return value;
}

function assertCategoryExists(db: DatabaseSync, slug: string): void {
  const row = db.prepare("SELECT slug FROM market_category WHERE slug = ?").get(slug);
  if (row === undefined) {
    throw new Error(`Unknown market category: ${slug}`);
  }
}

function toPricingModel(value: string): PricingModel {
  if (isPricingModel(value)) return value;
  throw new Error(`Unknown pricing model in database: ${value}`);
}

function toOpportunityConfidence(value: string | null): OpportunityConfidence | null {
  if (value === null) return null;
  if (isOpportunityConfidence(value)) return value;
  throw new Error(`Unknown opportunity confidence in database: ${value}`);
}

function toOpportunityStatus(value: string | null): OpportunityStatus | null {
  if (value === null) return null;
  if (isOpportunityStatus(value)) return value;
  throw new Error(`Unknown opportunity status in database: ${value}`);
}

function toOpportunityClassification(value: string | null): OpportunityClassification | null {
  if (value === null) return null;
  if (isOpportunityClassification(value)) return value;
  throw new Error(`Unknown opportunity classification in database: ${value}`);
}

function toOpportunityFactors(value: string | null): OpportunityFactor[] {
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

function toSource(row: Row): MarketSource {
  return {
    id: text(row, "source_id"),
    kind: toSourceKind(text(row, "source_kind")),
    name: text(row, "source_name"),
    url: nullableText(row, "source_url"),
    retrievedAt: text(row, "source_retrieved_at"),
  };
}

function toProviderSummary(row: Row): ProviderSummary {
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

function toService(row: Row): Service {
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

function toObservation(row: Row, subjectType: Observation["subjectType"], subjectId: string): Observation {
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

function nowIso(): string {
  return new Date().toISOString();
}

/** SQLite reports UNIQUE/PK failures with these extended result codes. */
function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const errcode = "errcode" in error ? error.errcode : undefined;
  return errcode === 1555 || errcode === 2067;
}

const PROVIDER_SELECT = `
  p.id, p.name, p.category, p.website, p.description,
  p.marketplace, p.profile_url, p.display_name, p.country, p.public_rating, p.review_count,
  p.total_completed_orders, p.published_skills_json, p.profile_description, p.response_time,
  p.opportunity_score, p.opportunity_rationale, p.opportunity_confidence, p.opportunity_status,
  p.opportunity_classification, p.opportunity_factors_json, p.opportunity_assessed_at,
  p.created_at, p.updated_at, p.last_observed_at,
  ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at,
  (SELECT COUNT(*) FROM service s WHERE s.provider_id = p.id) AS service_count
`;

const LIST_PROVIDERS_SQL = `
  SELECT ${PROVIDER_SELECT}
  FROM provider p
  JOIN market_source ms ON ms.id = p.source_id
  WHERE (? IS NULL OR p.category = ?)
  ORDER BY p.opportunity_score IS NULL, p.opportunity_score DESC, p.name COLLATE NOCASE, p.id
`;

const GET_PROVIDER_SQL = `
  SELECT ${PROVIDER_SELECT}
  FROM provider p
  JOIN market_source ms ON ms.id = p.source_id
  WHERE p.id = ?
`;

const LIST_SERVICES_SQL = `
  SELECT s.id, s.provider_id, s.name, s.description, s.pricing_model, s.price_note, s.url,
         s.deliverables_json, s.technologies_json, s.integrations_json, s.category_slug, s.published_prices_json,
         s.created_at, s.updated_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
  FROM service s
  JOIN market_source ms ON ms.id = s.source_id
  WHERE s.provider_id = ?
  ORDER BY s.name COLLATE NOCASE, s.id
`;

const LIST_OBSERVATIONS_SQL = `
  SELECT o.id, o.field, o.value, o.observed_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
  FROM observation o
  JOIN market_source ms ON ms.id = o.source_id
  WHERE o.provider_id = ?
  ORDER BY o.observed_at DESC, o.id DESC
`;

const INSERT_PROVIDER_SQL = `
  INSERT INTO provider (
    id, name, category, website, description,
    marketplace, profile_url, display_name, country, public_rating, review_count, total_completed_orders,
    published_skills_json, profile_description, response_time,
    opportunity_score, opportunity_rationale, opportunity_confidence, opportunity_status,
    source_id, created_at, updated_at, last_observed_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;
const INSERT_SERVICE_SQL = `
  INSERT INTO service (
    id, provider_id, name, description, pricing_model, price_note, url,
    deliverables_json, technologies_json, integrations_json, category_slug, published_prices_json,
    source_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;
const INSERT_OBSERVATION_SQL = "INSERT INTO observation (id, provider_id, service_id, field, value, source_id, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
const INSERT_SOURCE_SQL = "INSERT INTO market_source (id, kind, name, url, retrieved_at) VALUES (?, ?, ?, ?, ?)";
const FIND_SOURCE_SQL = "SELECT id FROM market_source WHERE kind = ? AND name = ? AND ((url IS NULL AND ? IS NULL) OR url = ?)";
const TOUCH_SOURCE_SQL = "UPDATE market_source SET retrieved_at = ? WHERE id = ?";
const FIND_PROVIDER_SQL = "SELECT id FROM provider WHERE id = ?";

/**
 * One fixed statement per observable field: the field name decides which
 * prepared statement runs, so no column name is ever built from input.
 */
const PROVIDER_FIELD_UPDATES: Record<ProviderObservableField, string> = {
  category: "UPDATE provider SET category = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  website: "UPDATE provider SET website = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  description: "UPDATE provider SET description = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  marketplace: "UPDATE provider SET marketplace = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  profileUrl: "UPDATE provider SET profile_url = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  displayName: "UPDATE provider SET display_name = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  country: "UPDATE provider SET country = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  publicRating: "UPDATE provider SET public_rating = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  reviewCount: "UPDATE provider SET review_count = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  totalCompletedOrders: "UPDATE provider SET total_completed_orders = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  profileDescription: "UPDATE provider SET profile_description = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  responseTime: "UPDATE provider SET response_time = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  opportunityScore: "UPDATE provider SET opportunity_score = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  opportunityRationale: "UPDATE provider SET opportunity_rationale = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  opportunityConfidence: "UPDATE provider SET opportunity_confidence = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
  opportunityStatus: "UPDATE provider SET opportunity_status = ?, updated_at = ?, last_observed_at = ? WHERE id = ?",
};

function inTransaction(db: DatabaseSync, run: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    run();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Reuse one row per (kind, name, url) so repeated captures stay idempotent. */
function resolveSource(db: DatabaseSync, input: SourceInput): string {
  const capturedAt = nowIso();
  const existing = db.prepare(FIND_SOURCE_SQL).get(input.kind, input.name, input.url, input.url);
  if (existing !== undefined) {
    const id = text(existing, "id");
    db.prepare(TOUCH_SOURCE_SQL).run(capturedAt, id);
    return id;
  }
  const id = randomUUID();
  db.prepare(INSERT_SOURCE_SQL).run(id, input.kind, input.name, input.url, capturedAt);
  return id;
}

function requireProviderRow(db: DatabaseSync, providerId: string): Row {
  const row = db.prepare(FIND_PROVIDER_SQL).get(providerId);
  if (row === undefined) throw new RecordNotFoundError("Provider not found");
  return row;
}

function readProviderDetail(db: DatabaseSync, id: string): ProviderDetail | null {
  const row = db.prepare(GET_PROVIDER_SQL).get(id);
  if (row === undefined) return null;
  const services = db.prepare(LIST_SERVICES_SQL).all(id).map((service) => toService(service));
  const observations = db.prepare(LIST_OBSERVATIONS_SQL).all(id)
    .map((observation) => toObservation(observation, "provider", id));
  return { ...toProviderSummary(row), services, observations };
}

function requireProviderDetail(db: DatabaseSync, id: string): ProviderDetail {
  const detail = readProviderDetail(db, id);
  if (detail === null) throw new RecordNotFoundError("Provider not found");
  return detail;
}

function insertProviderObservationRow(db: DatabaseSync, providerId: string, field: string, value: string, sourceId: string, observedAt: string): void {
  db.prepare(INSERT_OBSERVATION_SQL).run(randomUUID(), providerId, null, field, value, sourceId, observedAt);
}

function insertProviderObservations(db: DatabaseSync, providerId: string, sourceId: string, createdAt: string, input: ProviderInput): void {
  insertProviderObservationRow(db, providerId, "category", input.category, sourceId, createdAt);
  const optional: Array<[ProviderObservableField, string | null | undefined]> = [
    ["website", input.website],
    ["description", input.description],
    ["marketplace", input.marketplace],
    ["profileUrl", input.profileUrl],
    ["displayName", input.displayName],
    ["country", input.country],
    ["profileDescription", input.profileDescription],
    ["responseTime", input.responseTime],
  ];
  for (const [field, value] of optional) {
    if (value !== null && value !== undefined) insertProviderObservationRow(db, providerId, field, value, sourceId, createdAt);
  }
  if (input.publicRating !== null && input.publicRating !== undefined) {
    insertProviderObservationRow(db, providerId, "publicRating", String(input.publicRating), sourceId, createdAt);
  }
  if (input.reviewCount !== null && input.reviewCount !== undefined) {
    insertProviderObservationRow(db, providerId, "reviewCount", String(input.reviewCount), sourceId, createdAt);
  }
  if (input.totalCompletedOrders !== null && input.totalCompletedOrders !== undefined) {
    insertProviderObservationRow(db, providerId, "totalCompletedOrders", String(input.totalCompletedOrders), sourceId, createdAt);
  }
}

function insertProvider(db: DatabaseSync, input: ProviderInput): string {
  const id = randomUUID();
  const createdAt = nowIso();
  inTransaction(db, () => {
    assertCategoryExists(db, input.category);
    const sourceId = resolveSource(db, input.source);
    try {
      db.prepare(INSERT_PROVIDER_SQL).run(
        id, input.name, input.category, input.website ?? null, input.description ?? null,
        input.marketplace ?? null, input.profileUrl ?? null, input.displayName ?? null, input.country ?? null,
        input.publicRating ?? null, input.reviewCount ?? null, input.totalCompletedOrders ?? null,
        JSON.stringify(input.publishedSkills ?? []), input.profileDescription ?? null, input.responseTime ?? null,
        null, null, null, null,
        sourceId, createdAt, createdAt, createdAt,
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateRecordError(`A provider named "${input.name}" is already captured.`);
      throw error;
    }
    insertProviderObservations(db, id, sourceId, createdAt, input);
  });
  return id;
}

function providerObservationValue(db: DatabaseSync, field: ProviderObservableField, value: string): string | number {
  if (field === "category") {
    assertCategoryExists(db, value);
    return value;
  }
  if (field === "opportunityScore") {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) throw new Error("Opportunity score must be an integer between 0 and 100");
    return parsed;
  }
  if (field === "publicRating") {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5) throw new Error("Public rating must be a number between 0 and 5");
    return parsed;
  }
  if (field === "reviewCount" || field === "totalCompletedOrders") {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${field} must be a non-negative integer`);
    return parsed;
  }
  return value;
}

function insertProviderObservation(db: DatabaseSync, providerId: string, input: ObservationInput): void {
  const observedAt = nowIso();
  inTransaction(db, () => {
    requireProviderRow(db, providerId);
    const boundValue = providerObservationValue(db, input.field, input.value);
    const sourceId = resolveSource(db, input.source);
    db.prepare(PROVIDER_FIELD_UPDATES[input.field]).run(boundValue, observedAt, observedAt, providerId);
    db.prepare(INSERT_OBSERVATION_SQL).run(randomUUID(), providerId, null, input.field, input.value, sourceId, observedAt);
  });
}

function insertService(db: DatabaseSync, providerId: string, input: ServiceInput): string {
  const id = randomUUID();
  const createdAt = nowIso();
  inTransaction(db, () => {
    requireProviderRow(db, providerId);
    if (input.categorySlug) assertCategoryExists(db, input.categorySlug);
    const sourceId = resolveSource(db, input.source);
    try {
      db.prepare(INSERT_SERVICE_SQL).run(
        id, providerId, input.name, input.description ?? null, input.pricingModel,
        input.priceNote ?? null, input.url ?? null,
        JSON.stringify(input.deliverables ?? []),
        JSON.stringify(input.technologies ?? []),
        JSON.stringify(input.integrations ?? []),
        input.categorySlug ?? null,
        JSON.stringify(input.publishedPrices ?? []),
        sourceId, createdAt, createdAt,
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateRecordError(`A service named "${input.name}" is already captured for this provider.`);
      }
      throw error;
    }
  });
  return id;
}

function readService(db: DatabaseSync, providerId: string, serviceId: string): Service {
  const row = db.prepare(LIST_SERVICES_SQL).all(providerId).find((service) => text(service, "id") === serviceId);
  if (row === undefined) throw new RecordNotFoundError("Service not found after create");
  return toService(row);
}

function readSources(db: DatabaseSync): MarketSource[] {
  const rows = db.prepare(
    "SELECT id, kind, name, url, retrieved_at FROM market_source ORDER BY retrieved_at DESC, name COLLATE NOCASE, id",
  ).all();
  return rows.map((row) => ({
    id: text(row, "id"),
    kind: toSourceKind(text(row, "kind")),
    name: text(row, "name"),
    url: nullableText(row, "url"),
    retrievedAt: text(row, "retrieved_at"),
  }));
}

const SUMMARY_RECENT_OBSERVATIONS_SQL = `
  SELECT o.id, o.provider_id, o.service_id, o.field, o.value, o.observed_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
  FROM observation o
  JOIN market_source ms ON ms.id = o.source_id
  ORDER BY o.observed_at DESC, o.id DESC
  LIMIT ?
`;

const RECIPE_SELECT = `
  r.id, r.name, r.description, r.business_problem, r.intended_users_json, r.required_integrations_json,
  r.required_ai_models_json, r.configuration_requirements, r.estimated_operating_cost, r.technical_complexity,
  r.deployment_requirements, r.verification_status, r.version, r.creator_publisher, r.lifecycle_state,
  r.credential_refs_json, r.permission_manifest_json,
  r.prompt, r.tags_json, r.created_at, r.updated_at,
  ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
`;

const LIST_RECIPES_SQL = `
  SELECT ${RECIPE_SELECT}
  FROM automation_recipe r
  JOIN market_source ms ON ms.id = r.source_id
  ORDER BY r.name COLLATE NOCASE, r.id
`;

const GET_RECIPE_SQL = `
  SELECT ${RECIPE_SELECT}
  FROM automation_recipe r
  JOIN market_source ms ON ms.id = r.source_id
  WHERE r.id = ?
`;

function readWorkspaceSummary(db: DatabaseSync): WorkspaceSummary {
  const providerCount = int(db.prepare("SELECT COUNT(*) AS count FROM provider").get() ?? {}, "count");
  const serviceCount = int(db.prepare("SELECT COUNT(*) AS count FROM service").get() ?? {}, "count");
  const scoredRow = db.prepare("SELECT COUNT(*) AS count, AVG(opportunity_score) AS avg_score FROM provider WHERE opportunity_score IS NOT NULL").get() ?? {};
  const scoredCount = int(scoredRow, "count");
  const avg = scoredRow.avg_score;
  const averageScore = typeof avg === "number" ? Math.round(avg * 10) / 10 : null;

  const byCategory = db.prepare(
    "SELECT category, COUNT(*) AS count FROM provider GROUP BY category ORDER BY count DESC, category",
  ).all().map((row) => ({ category: toMarketCategory(text(row, "category")), count: int(row, "count") }));

  const byStatus = db.prepare(
    "SELECT COALESCE(opportunity_status, 'unscored') AS status, COUNT(*) AS count FROM provider GROUP BY COALESCE(opportunity_status, 'unscored') ORDER BY count DESC, status",
  ).all().map((row) => {
    const status = text(row, "status");
    return {
      status: status === "unscored" ? "unscored" as const : toOpportunityStatus(status) ?? "unscored" as const,
      count: int(row, "count"),
    };
  });

  const topOpportunities = db.prepare(LIST_PROVIDERS_SQL).all(null, null)
    .map((row) => toProviderSummary(row))
    .filter((provider) => provider.opportunityScore !== null)
    .slice(0, 5);

  const recentObservations = db.prepare(SUMMARY_RECENT_OBSERVATIONS_SQL).all(8).map((row) => {
    const providerId = nullableText(row, "provider_id");
    const serviceId = nullableText(row, "service_id");
    if (providerId !== null) return toObservation(row, "provider", providerId);
    return toObservation(row, "service", serviceId ?? "");
  });

  return { providerCount, serviceCount, scoredCount, averageScore, byCategory, byStatus, topOpportunities, recentObservations };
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

function toAutomationLifecycleState(value: string): AutomationLifecycleState {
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

function toAutomationRecipe(row: Row): AutomationRecipe {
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

function insertAutomationRecipe(db: DatabaseSync, input: AutomationRecipeInput): AutomationRecipe {
  const id = randomUUID();
  const createdAt = nowIso();
  const verificationStatus = input.verificationStatus ?? "draft";
  const version = input.version?.trim() || "1.0.0";
  const lifecycleState: AutomationLifecycleState = "DRAFT";
  inTransaction(db, () => {
    const sourceId = resolveSource(db, input.source);
    try {
      const credentialRefs = JSON.stringify((input.credentialRefs ?? []).map((r) => ({
        name: r.name, kind: r.kind, envVar: r.envVar ?? null, required: r.required === true, notes: r.notes ?? null,
        bindingStatus: r.bindingStatus === "bound" || r.bindingStatus === "attested" ? r.bindingStatus : "unbound",
        bindingNote: r.bindingNote ?? null,
      })));
      const permissionManifest = JSON.stringify((input.permissionManifest ?? []).map((p) => ({
        system: p.system, action: p.action, scope: p.scope, requiresExplicitAuthorization: p.requiresExplicitAuthorization === true, notes: p.notes ?? null,
      })));
      db.prepare(
        `INSERT INTO automation_recipe (
          id, name, description, business_problem, intended_users_json, required_integrations_json,
          required_ai_models_json, configuration_requirements, estimated_operating_cost, technical_complexity,
          deployment_requirements, verification_status, version, creator_publisher, lifecycle_state,
          credential_refs_json, permission_manifest_json,
          prompt, tags_json, source_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id, input.name, input.description ?? null, input.businessProblem ?? null,
        JSON.stringify(input.intendedUsers ?? []), JSON.stringify(input.requiredIntegrations ?? []),
        JSON.stringify(input.requiredAiModels ?? []), input.configurationRequirements ?? null,
        input.estimatedOperatingCost ?? null, input.technicalComplexity ?? null,
        input.deploymentRequirements ?? null, verificationStatus, version, input.creatorPublisher ?? null, lifecycleState,
        credentialRefs, permissionManifest,
        input.prompt, JSON.stringify(input.tags), sourceId, createdAt, createdAt,
      );
      db.prepare(
        "INSERT INTO automation_lifecycle_event (id, recipe_id, from_state, to_state, note, evidence, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(randomUUID(), id, null, lifecycleState, "Recipe created", null, sourceId, createdAt);
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateRecordError(`An automation recipe named "${input.name}" already exists.`);
      throw error;
    }
  });
  const row = db.prepare(GET_RECIPE_SQL).get(id);
  if (row === undefined) throw new RecordNotFoundError("Automation recipe not found after create");
  return toAutomationRecipe(row);
}

const ALLOWED_DESIGN_LIFECYCLE_STATES = new Set<AutomationLifecycleState>(["DRAFT", "CONFIGURATION", "TESTING", "APPROVED"]);

function toLifecycleEvent(row: Row): AutomationLifecycleEvent {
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

function transitionAutomationRecipeLifecycle(db: DatabaseSync, id: string, toState: AutomationLifecycleState, note: string | null, evidence: string | null, source: SourceInput): AutomationRecipe {
  if (!ALLOWED_DESIGN_LIFECYCLE_STATES.has(toState)) {
    throw new Error("ACTIVE/MONITORING transitions require separate trust-boundary approval and are not enabled.");
  }
  const normalizedEvidence = evidence?.trim() || null;
  if (toState === "APPROVED" && !normalizedEvidence) {
    throw new Error("Approval evidence is required for APPROVED transitions.");
  }
  const createdAt = nowIso();
  inTransaction(db, () => {
    const row = db.prepare(GET_RECIPE_SQL).get(id);
    if (row === undefined) throw new RecordNotFoundError("Automation recipe not found");
    const fromState = toAutomationLifecycleState(text(row, "lifecycle_state"));
    if (!ALLOWED_DESIGN_LIFECYCLE_STATES.has(fromState)) {
      throw new Error("Current lifecycle state cannot be transitioned in design-time mode.");
    }
    const sourceId = resolveSource(db, source);
    db.prepare("UPDATE automation_recipe SET lifecycle_state = ?, updated_at = ? WHERE id = ?").run(toState, createdAt, id);
    db.prepare(
      "INSERT INTO automation_lifecycle_event (id, recipe_id, from_state, to_state, note, evidence, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(randomUUID(), id, fromState, toState, note, normalizedEvidence, sourceId, createdAt);
  });
  const row = db.prepare(GET_RECIPE_SQL).get(id);
  if (row === undefined) throw new RecordNotFoundError("Automation recipe not found after transition");
  return toAutomationRecipe(row);
}

function listAutomationLifecycleEvents(db: DatabaseSync, id: string): AutomationLifecycleEvent[] {
  const recipe = db.prepare("SELECT id FROM automation_recipe WHERE id = ?").get(id);
  if (recipe === undefined) throw new RecordNotFoundError("Automation recipe not found");
  return db.prepare(`
    SELECT e.id, e.recipe_id, e.from_state, e.to_state, e.note, e.evidence, e.created_at,
           ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
    FROM automation_lifecycle_event e
    JOIN market_source ms ON ms.id = e.source_id
    WHERE e.recipe_id = ?
    ORDER BY e.created_at DESC, e.id DESC
  `).all(id).map((row) => toLifecycleEvent(row));
}

function readCategories(db: DatabaseSync): MarketCategoryInfo[] {
  return db.prepare("SELECT slug, name, description, sort_order FROM market_category ORDER BY sort_order, name COLLATE NOCASE").all().map((row) => ({
    slug: text(row, "slug"),
    name: text(row, "name"),
    description: nullableText(row, "description"),
    sortOrder: int(row, "sort_order"),
  }));
}

function computeOpportunityFactors(db: DatabaseSync, providerId: string, row: Row): OpportunityFactor[] {
  const serviceCount = int(row, "service_count");
  const obsCount = int(db.prepare("SELECT COUNT(*) AS count FROM observation WHERE provider_id = ?").get(providerId) ?? {}, "count");
  const lastObservedAt = text(row, "last_observed_at");
  const ageMs = Date.now() - Date.parse(lastObservedAt);
  const ageDays = Number.isFinite(ageMs) ? Math.max(0, Math.round(ageMs / 86_400_000)) : null;
  const factors: OpportunityFactor[] = [
    { key: "service_count", label: "Services captured", value: serviceCount, kind: "observed", evidence: "Count of service records linked to this provider." },
    { key: "observation_count", label: "Observations captured", value: obsCount, kind: "observed", evidence: "Count of sourced observation records for this provider." },
  ];
  if (ageDays !== null) factors.push({ key: "observation_recency_days", label: "Days since last observation", value: ageDays, unit: "days", kind: "calculated", evidence: "Calculated from last_observed_at; recency only, not demand." });
  const reviewCount = nullableInt(row, "review_count");
  if (reviewCount !== null) factors.push({ key: "review_count", label: "Provider review count", value: reviewCount, kind: "observed", evidence: "Provider-level public review count; not service-specific demand." });
  const rating = nullableReal(row, "public_rating");
  if (rating !== null) factors.push({ key: "public_rating", label: "Provider public rating", value: rating, kind: "observed", evidence: "Provider-level public rating; not service-specific demand." });
  const orders = nullableInt(row, "total_completed_orders");
  if (orders !== null) factors.push({ key: "total_completed_orders", label: "Provider total completed orders", value: orders, kind: "observed", evidence: "Seller-wide completed orders; do not treat as service-specific demand." });
  return factors;
}

function insertOpportunitySnapshot(db: DatabaseSync, providerId: string, input: OpportunityAssessmentInput, factors: OpportunityFactor[], score: number | null, confidence: OpportunityConfidence | null, status: OpportunityStatus | null): void {
  const sourceId = resolveSource(db, input.source);
  db.prepare(
    `INSERT INTO opportunity_snapshot (id, provider_id, classification, score, confidence, status, factors_json, summary, kind, source_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), providerId, input.classification, score, confidence, status, JSON.stringify(factors), input.summary ?? null, input.kind, sourceId, nowIso());
}

function assessOpportunity(db: DatabaseSync, providerId: string, input: OpportunityAssessmentInput): ProviderDetail {
  inTransaction(db, () => {
    const row = db.prepare(GET_PROVIDER_SQL).get(providerId);
    if (row === undefined) throw new RecordNotFoundError("Provider not found");
    const factors = input.factors && input.factors.length > 0 ? input.factors : computeOpportunityFactors(db, providerId, row);
    const assessedAt = nowIso();
    const sourceId = resolveSource(db, input.source);
    db.prepare(
      `UPDATE provider SET opportunity_classification = ?, opportunity_factors_json = ?, opportunity_assessed_at = ?,
       opportunity_assessment_source_id = ?, updated_at = ?, last_observed_at = ? WHERE id = ?`,
    ).run(input.classification, JSON.stringify(factors), assessedAt, sourceId, assessedAt, assessedAt, providerId);
    insertOpportunitySnapshot(db, providerId, input, factors, nullableInt(row, "opportunity_score"), toOpportunityConfidence(nullableText(row, "opportunity_confidence")), toOpportunityStatus(nullableText(row, "opportunity_status")));
  });
  return requireProviderDetail(db, providerId);
}

function listSnapshots(db: DatabaseSync, providerId: string): OpportunitySnapshot[] {
  if (db.prepare(FIND_PROVIDER_SQL).get(providerId) === undefined) throw new RecordNotFoundError("Provider not found");
  const rows = db.prepare(
    `SELECT s.id, s.provider_id, s.classification, s.score, s.confidence, s.status, s.factors_json, s.summary, s.kind, s.created_at,
            ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
     FROM opportunity_snapshot s
     JOIN market_source ms ON ms.id = s.source_id
     WHERE s.provider_id = ?
     ORDER BY s.created_at DESC, s.id DESC`,
  ).all(providerId);
  return rows.map((row) => ({
    id: text(row, "id"),
    providerId: text(row, "provider_id"),
    classification: toOpportunityClassification(nullableText(row, "classification")),
    score: nullableInt(row, "score"),
    confidence: toOpportunityConfidence(nullableText(row, "confidence")),
    status: toOpportunityStatus(nullableText(row, "status")),
    factors: toOpportunityFactors(nullableText(row, "factors_json")),
    summary: nullableText(row, "summary"),
    kind: ((): OpportunitySnapshot["kind"] => {
      const kind = text(row, "kind");
      return kind === "observed" || kind === "calculated" || kind === "ai" || kind === "unverified" ? kind : "unverified";
    })(),
    source: toSource(row),
    createdAt: text(row, "created_at"),
  }));
}

function collectReportSources(detail: ProviderDetail, snapshots: OpportunitySnapshot[]): MarketSource[] {
  const sources = new Map<string, MarketSource>();
  const add = (source: MarketSource) => { sources.set(source.id, source); };
  add(detail.source);
  for (const service of detail.services) add(service.source);
  for (const observation of detail.observations) add(observation.source);
  for (const snapshot of snapshots) add(snapshot.source);
  return [...sources.values()];
}

function buildReportNextActions(detail: ProviderDetail, snapshots: OpportunitySnapshot[]): string[] {
  const actions: string[] = [];
  if (!detail.opportunityClassification) {
    actions.push("Classify the opportunity (ESTABLISHED/EMERGING/UNDERSERVED/COMMODITISED) using sourced evidence.");
  }
  if (detail.services.length === 0) {
    actions.push("Capture at least one service with pricing/deliverables and source attribution.");
  }
  if (detail.observations.length < 3) {
    actions.push("Add more sourced observations to improve evidence quality before making build decisions.");
  }
  if (snapshots.some((s) => s.kind === "ai") || detail.opportunityFactors.some((f) => f.kind === "ai")) {
    actions.push("Review captured AI interpretations as hypotheses only; validate with observed evidence before acting. Do not treat AI output as confirmed fact.");
  }
  if (detail.opportunityClassification === "UNDERSERVED" || detail.opportunityClassification === "EMERGING") {
    actions.push("Draft a scoped MVP plan in Studio; identify integrations, credentials, and validation signals.");
  }
  if (detail.opportunityClassification === "COMMODITISED") {
    actions.push("Validate differentiation before building; avoid treating commodity supply as unmet demand.");
  }
  if (actions.length === 0) actions.push("Review evidence and decide: monitor, customise an existing automation, or plan a build.");
  return actions.map((line) => `- ${line}`);
}

function buildReportSections(detail: ProviderDetail, snapshots: OpportunitySnapshot[]): IntelligenceReportSection[] {
  const observedLines = [
    `Provider: ${detail.name} (${detail.category})`,
    `Provider source: ${detail.source.name}${detail.source.url ? ` (${detail.source.url})` : ""}`,
    `Services captured: ${detail.services.length}`,
    `Observations captured: ${detail.observations.length}`,
  ];
  if (detail.website) observedLines.push(`Website: ${detail.website}`);
  if (detail.description) observedLines.push(`Description: ${detail.description}`);
  const serviceLines = detail.services.slice(0, 10).map((service) => {
    const bits = [service.name, `pricing=${service.pricingModel}`];
    if (service.priceNote) bits.push(`price=${service.priceNote}`);
    bits.push(`source=${service.source.name}`);
    return `- ${bits.join(" | ")}`;
  });
  const factorLines = detail.opportunityFactors.map((factor) => {
    const value = factor.value === null ? "n/a" : String(factor.value);
    return `- [${factor.kind}] ${factor.label}: ${value}${factor.unit ? ` ${factor.unit}` : ""}${factor.evidence ? ` — ${factor.evidence}` : ""}`;
  });
  const snapshotLines = snapshots.slice(0, 5).map((snap) =>
    `- ${snap.createdAt}: ${snap.classification ?? "UNCLASSIFIED"} score=${snap.score ?? "n/a"} confidence=${snap.confidence ?? "n/a"} status=${snap.status ?? "n/a"} kind=${snap.kind} source=${snap.source.name}`);
  const aiLines = snapshots.filter((snap) => snap.kind === "ai").slice(0, 5).map((snap) =>
    `- [AI interpretation, not confirmed fact] ${snap.summary ?? "No summary"} (source: ${snap.source.name}, ${snap.createdAt})`);

  const sections: IntelligenceReportSection[] = [{ title: "Observed facts", kind: "observed", lines: observedLines }];
  if (serviceLines.length > 0) sections.push({ title: "Observed services", kind: "observed", lines: serviceLines });
  if (factorLines.length > 0) sections.push({ title: "Opportunity factors", kind: "calculated", lines: factorLines });
  if (aiLines.length > 0) sections.push({ title: "AI interpretations (not confirmed fact)", kind: "ai", lines: aiLines });
  if (snapshotLines.length > 0) sections.push({ title: "Assessment history", kind: "calculated", lines: snapshotLines });
  sections.push({ title: "Recommended next actions", kind: "calculated", lines: buildReportNextActions(detail, snapshots) });
  return sections;
}

function buildProviderReport(detail: ProviderDetail, snapshots: OpportunitySnapshot[]): IntelligenceReport {
  const summary = detail.opportunityClassification
    ? `${detail.name} is currently classified as ${detail.opportunityClassification} with score ${detail.opportunityScore ?? "n/a"} (${detail.opportunityConfidence ?? "unknown confidence"}).`
    : `${detail.name} has no opportunity classification yet; report contains observed facts only.`;
  return {
    providerId: detail.id,
    providerName: detail.name,
    generatedAt: new Date().toISOString(),
    classification: detail.opportunityClassification,
    score: detail.opportunityScore,
    confidence: detail.opportunityConfidence,
    status: detail.opportunityStatus,
    summary,
    sections: buildReportSections(detail, snapshots),
    sources: collectReportSources(detail, snapshots),
    caveats: [
      "This report is generated from captured records only. It does not scrape or fabricate marketplace data.",
      "Provider-level metrics (reviews/orders/rating) are not service-specific demand unless explicitly captured as such.",
      "AI interpretations, if present, must be treated as interpretation and not confirmed fact.",
      "Unverified claims are not confirmed demand.",
    ],
  };
}

function buildStore(db: DatabaseSync): IntelligenceStore {
  return {
    listCategories: async () => readCategories(db),
    listProviders: async (category) => {
      const filter = category ?? null;
      return db.prepare(LIST_PROVIDERS_SQL).all(filter, filter).map((row) => toProviderSummary(row));
    },
    getProvider: async (id) => readProviderDetail(db, id),
    createProvider: async (input) => requireProviderDetail(db, insertProvider(db, input)),
    recordProviderObservation: async (providerId, input) => {
      insertProviderObservation(db, providerId, input);
      return requireProviderDetail(db, providerId);
    },
    createService: async (providerId, input) => readService(db, providerId, insertService(db, providerId, input)),
    listSources: async () => readSources(db),
    getWorkspaceSummary: async () => readWorkspaceSummary(db),
    assessProviderOpportunity: async (providerId, input) => assessOpportunity(db, providerId, input),
    listOpportunitySnapshots: async (providerId) => listSnapshots(db, providerId),
    getProviderReport: async (providerId) => {
      const detail = readProviderDetail(db, providerId);
      if (detail === null) return null;
      return buildProviderReport(detail, listSnapshots(db, providerId));
    },
    listAutomationRecipes: async () => db.prepare(LIST_RECIPES_SQL).all().map((row) => toAutomationRecipe(row)),
    getAutomationRecipe: async (id) => {
      const row = db.prepare(GET_RECIPE_SQL).get(id);
      return row === undefined ? null : toAutomationRecipe(row);
    },
    createAutomationRecipe: async (input) => insertAutomationRecipe(db, input),
    transitionAutomationRecipeLifecycle: async (id, toState, note, evidence, source) => transitionAutomationRecipeLifecycle(db, id, toState, note, evidence, source),
    listAutomationLifecycleEvents: async (id) => listAutomationLifecycleEvents(db, id),
    deleteAutomationRecipe: async (id) => {
      const result = db.prepare("DELETE FROM automation_recipe WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
    close: () => db.close(),
  };
}
