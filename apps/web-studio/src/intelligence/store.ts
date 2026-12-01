import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { migrate } from "./schema.js";
import {
  isMarketCategory,
  isOpportunityConfidence,
  isOpportunityStatus,
  isPricingModel,
  type AutomationRecipe,
  type AutomationRecipeInput,
  type MarketCategory,
  type MarketSource,
  type Observation,
  type ObservationInput,
  type OpportunityConfidence,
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
  listProviders(category?: MarketCategory): Promise<ProviderSummary[]>;
  getProvider(id: string): Promise<ProviderDetail | null>;
  createProvider(input: ProviderInput): Promise<ProviderDetail>;
  recordProviderObservation(providerId: string, input: ObservationInput): Promise<ProviderDetail>;
  createService(providerId: string, input: ServiceInput): Promise<Service>;
  listSources(): Promise<MarketSource[]>;
  getWorkspaceSummary(): Promise<WorkspaceSummary>;
  listAutomationRecipes(): Promise<AutomationRecipe[]>;
  getAutomationRecipe(id: string): Promise<AutomationRecipe | null>;
  createAutomationRecipe(input: AutomationRecipeInput): Promise<AutomationRecipe>;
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

function toSourceKind(value: string): SourceKind {
  if (value === "manual" || value === "feed") return value;
  throw new Error(`Unknown market source kind in database: ${value}`);
}

function toMarketCategory(value: string): MarketCategory {
  if (isMarketCategory(value)) return value;
  throw new Error(`Unknown market category in database: ${value}`);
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
    opportunityScore: nullableInt(row, "opportunity_score"),
    opportunityRationale: nullableText(row, "opportunity_rationale"),
    opportunityConfidence: toOpportunityConfidence(nullableText(row, "opportunity_confidence")),
    opportunityStatus: toOpportunityStatus(nullableText(row, "opportunity_status")),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    lastObservedAt: text(row, "last_observed_at"),
    serviceCount: int(row, "service_count"),
    source: toSource(row),
  };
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

const LIST_PROVIDERS_SQL = `
  SELECT p.id, p.name, p.category, p.website, p.description,
         p.opportunity_score, p.opportunity_rationale, p.opportunity_confidence, p.opportunity_status,
         p.created_at, p.updated_at, p.last_observed_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at,
         (SELECT COUNT(*) FROM service s WHERE s.provider_id = p.id) AS service_count
  FROM provider p
  JOIN market_source ms ON ms.id = p.source_id
  WHERE (? IS NULL OR p.category = ?)
  ORDER BY p.opportunity_score IS NULL, p.opportunity_score DESC, p.name COLLATE NOCASE, p.id
`;

const GET_PROVIDER_SQL = `
  SELECT p.id, p.name, p.category, p.website, p.description,
         p.opportunity_score, p.opportunity_rationale, p.opportunity_confidence, p.opportunity_status,
         p.created_at, p.updated_at, p.last_observed_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at,
         (SELECT COUNT(*) FROM service s WHERE s.provider_id = p.id) AS service_count
  FROM provider p
  JOIN market_source ms ON ms.id = p.source_id
  WHERE p.id = ?
`;

const LIST_SERVICES_SQL = `
  SELECT s.id, s.provider_id, s.name, s.description, s.pricing_model, s.price_note, s.url, s.created_at, s.updated_at,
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

const INSERT_PROVIDER_SQL = "INSERT INTO provider (id, name, category, website, description, source_id, created_at, updated_at, last_observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
const INSERT_SERVICE_SQL = "INSERT INTO service (id, provider_id, name, description, pricing_model, price_note, url, source_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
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

function insertProviderObservations(db: DatabaseSync, providerId: string, sourceId: string, createdAt: string, input: ProviderInput): void {
  db.prepare(INSERT_OBSERVATION_SQL).run(randomUUID(), providerId, null, "category", input.category, sourceId, createdAt);
  if (input.website !== null) {
    db.prepare(INSERT_OBSERVATION_SQL).run(randomUUID(), providerId, null, "website", input.website, sourceId, createdAt);
  }
  if (input.description !== null) {
    db.prepare(INSERT_OBSERVATION_SQL).run(randomUUID(), providerId, null, "description", input.description, sourceId, createdAt);
  }
}

function insertProvider(db: DatabaseSync, input: ProviderInput): string {
  const id = randomUUID();
  const createdAt = nowIso();
  inTransaction(db, () => {
    const sourceId = resolveSource(db, input.source);
    try {
      db.prepare(INSERT_PROVIDER_SQL).run(
        id, input.name, input.category, input.website, input.description, sourceId, createdAt, createdAt, createdAt,
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateRecordError(`A provider named "${input.name}" is already captured.`);
      throw error;
    }
    insertProviderObservations(db, id, sourceId, createdAt, input);
  });
  return id;
}

function providerObservationValue(field: ProviderObservableField, value: string): string | number {
  if (field !== "opportunityScore") return value;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    throw new Error("Opportunity score must be an integer between 0 and 100");
  }
  return parsed;
}

function insertProviderObservation(db: DatabaseSync, providerId: string, input: ObservationInput): void {
  const observedAt = nowIso();
  const boundValue = providerObservationValue(input.field, input.value);
  inTransaction(db, () => {
    requireProviderRow(db, providerId);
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
    const sourceId = resolveSource(db, input.source);
    try {
      db.prepare(INSERT_SERVICE_SQL).run(
        id, providerId, input.name, input.description, input.pricingModel,
        input.priceNote, input.url, sourceId, createdAt, createdAt,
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

const LIST_RECIPES_SQL = `
  SELECT r.id, r.name, r.description, r.prompt, r.tags_json, r.created_at, r.updated_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
  FROM automation_recipe r
  JOIN market_source ms ON ms.id = r.source_id
  ORDER BY r.name COLLATE NOCASE, r.id
`;

const GET_RECIPE_SQL = `
  SELECT r.id, r.name, r.description, r.prompt, r.tags_json, r.created_at, r.updated_at,
         ms.id AS source_id, ms.kind AS source_kind, ms.name AS source_name, ms.url AS source_url, ms.retrieved_at AS source_retrieved_at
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
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  } catch {
    return [];
  }
}

function toAutomationRecipe(row: Row): AutomationRecipe {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    description: nullableText(row, "description"),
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
  inTransaction(db, () => {
    const sourceId = resolveSource(db, input.source);
    try {
      db.prepare(
        "INSERT INTO automation_recipe (id, name, description, prompt, tags_json, source_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, input.name, input.description, input.prompt, JSON.stringify(input.tags), sourceId, createdAt, createdAt);
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateRecordError(`An automation recipe named "${input.name}" already exists.`);
      throw error;
    }
  });
  const row = db.prepare(GET_RECIPE_SQL).get(id);
  if (row === undefined) throw new RecordNotFoundError("Automation recipe not found after create");
  return toAutomationRecipe(row);
}

function buildStore(db: DatabaseSync): IntelligenceStore {
  return {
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
    listAutomationRecipes: async () => db.prepare(LIST_RECIPES_SQL).all().map((row) => toAutomationRecipe(row)),
    getAutomationRecipe: async (id) => {
      const row = db.prepare(GET_RECIPE_SQL).get(id);
      return row === undefined ? null : toAutomationRecipe(row);
    },
    createAutomationRecipe: async (input) => insertAutomationRecipe(db, input),
    deleteAutomationRecipe: async (id) => {
      const result = db.prepare("DELETE FROM automation_recipe WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
    close: () => db.close(),
  };
}
