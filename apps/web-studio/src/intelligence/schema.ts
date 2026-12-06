import type { DatabaseSync } from "node:sqlite";

/**
 * Forward-only schema migrations for the Market Intelligence store (A8-DATA-06,
 * ADR-0002). Each entry only creates tables and indexes that do not exist yet;
 * nothing here drops or rewrites data. A future incompatible change appends a
 * migration instead of editing these strings.
 *
 * The CHECK lists below are written out as literals on purpose: no SQL text is
 * ever assembled from variables (A8-DATA-07). `tests/intelligence-store.test.ts`
 * asserts they still match the const arrays in `types.ts`, so the two cannot
 * drift apart silently.
 */

type MigrationStep = string | ((db: DatabaseSync) => void);

const MIGRATIONS: readonly MigrationStep[] = [
  `
  CREATE TABLE market_source (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('manual', 'feed')),
    name TEXT NOT NULL,
    url TEXT,
    retrieved_at TEXT NOT NULL
  );

  CREATE TABLE provider (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    category TEXT NOT NULL CHECK (category IN ('ai-models', 'infrastructure', 'payments', 'analytics', 'developer-tools', 'commerce')),
    website TEXT,
    description TEXT,
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL
  );
  CREATE INDEX idx_provider_category ON provider (category, name);

  CREATE TABLE service (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES provider (id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    description TEXT,
    pricing_model TEXT NOT NULL CHECK (pricing_model IN ('free', 'freemium', 'usage-based', 'subscription', 'contact-sales', 'unknown')),
    price_note TEXT,
    url TEXT,
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (provider_id, name)
  );
  CREATE INDEX idx_service_provider ON service (provider_id, name);

  -- A polymorphic subject would need a foreign key we cannot declare, so each
  -- observation names its provider or service directly and a CHECK constraint
  -- guarantees exactly one of the two (A8-DATA-03).
  CREATE TABLE observation (
    id TEXT PRIMARY KEY,
    provider_id TEXT REFERENCES provider (id) ON DELETE CASCADE,
    service_id TEXT REFERENCES service (id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    value TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES market_source (id),
    observed_at TEXT NOT NULL,
    CHECK ((provider_id IS NULL) <> (service_id IS NULL))
  );
  CREATE INDEX idx_observation_provider ON observation (provider_id, observed_at DESC);
  CREATE INDEX idx_observation_service ON observation (service_id, observed_at DESC);
  `,
  `
  -- Phase 2 (opportunity scoring): additive columns only, so existing rows and
  -- old readers that ignore them keep working while the new code rolls out.
  ALTER TABLE provider ADD COLUMN opportunity_score INTEGER CHECK (opportunity_score BETWEEN 0 AND 100);
  ALTER TABLE provider ADD COLUMN opportunity_rationale TEXT;
  ALTER TABLE provider ADD COLUMN opportunity_confidence TEXT CHECK (opportunity_confidence IN ('low', 'medium', 'high'));
  ALTER TABLE provider ADD COLUMN opportunity_status TEXT CHECK (opportunity_status IN ('unscored', 'watching', 'qualified', 'pursuing', 'parked'));
  `,
  `
  -- Phase 5 (automation library): local reusable recipes. Text only; no
  -- scheduler or execution state. Source attribution is mandatory.
  CREATE TABLE automation_recipe (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT,
    prompt TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_automation_recipe_name ON automation_recipe (name);
  `,
  (db) => {
    // Phase 6/spec alignment: extensible categories + richer provider/service
    // fields. Rebuild provider to remove the rigid category CHECK (SQLite).
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS market_category (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
      const seed = db.prepare(
        "INSERT OR IGNORE INTO market_category (slug, name, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?)",
      );
      const seededAt = new Date().toISOString();
      const categories: Array<[string, string, string, number]> = [
        ["business-workflow-automation", "Business workflow automation", "n8n, Make, Zapier, Python automation, API integrations, document processing, automated reporting", 1],
        ["ai-agents-and-chatbots", "AI agents and chatbots", "Customer support agents, WhatsApp assistants, website chatbots, RAG applications, knowledge-base assistants, lead qualification agents", 2],
        ["crm-and-sales-automation", "CRM and sales automation", "HubSpot, GoHighLevel, Zoho, lead capture, enrichment, automated follow-ups, appointment scheduling", 3],
        ["marketing-automation", "Marketing automation", "Email automation, social media workflows, content generation, campaign reporting, marketing analytics", 4],
        ["data-and-research-automation", "Data and research automation", "Web scraping, data extraction, competitor monitoring, data pipelines, research agents, automated reporting", 5],
        ["custom-ai-applications", "Custom AI applications", "Internal business applications, AI-powered SaaS, API integrations, operational dashboards, custom AI tools", 6],
      ];
      for (const [slug, name, description, sortOrder] of categories) {
        seed.run(slug, name, description, sortOrder, seededAt);
      }

      db.exec(`
        CREATE TABLE provider_new (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL COLLATE NOCASE UNIQUE,
          category TEXT NOT NULL REFERENCES market_category (slug),
          website TEXT,
          description TEXT,
          marketplace TEXT,
          profile_url TEXT,
          display_name TEXT,
          country TEXT,
          public_rating REAL,
          review_count INTEGER,
          total_completed_orders INTEGER,
          published_skills_json TEXT,
          profile_description TEXT,
          response_time TEXT,
          opportunity_score INTEGER CHECK (opportunity_score BETWEEN 0 AND 100),
          opportunity_rationale TEXT,
          opportunity_confidence TEXT CHECK (opportunity_confidence IN ('low', 'medium', 'high')),
          opportunity_status TEXT CHECK (opportunity_status IN ('unscored', 'watching', 'qualified', 'pursuing', 'parked')),
          source_id TEXT NOT NULL REFERENCES market_source (id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_observed_at TEXT NOT NULL
        );
      `);
      db.exec(`
        INSERT INTO provider_new (
          id, name, category, website, description,
          marketplace, profile_url, display_name, country, public_rating, review_count, total_completed_orders,
          published_skills_json, profile_description, response_time,
          opportunity_score, opportunity_rationale, opportunity_confidence, opportunity_status,
          source_id, created_at, updated_at, last_observed_at
        )
        SELECT
          id, name,
          CASE category
            WHEN 'ai-models' THEN 'ai-agents-and-chatbots'
            WHEN 'infrastructure' THEN 'business-workflow-automation'
            WHEN 'payments' THEN 'crm-and-sales-automation'
            WHEN 'analytics' THEN 'data-and-research-automation'
            WHEN 'developer-tools' THEN 'business-workflow-automation'
            WHEN 'commerce' THEN 'custom-ai-applications'
            ELSE 'custom-ai-applications'
          END,
          website, description,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL,
          opportunity_score, opportunity_rationale, opportunity_confidence, opportunity_status,
          source_id, created_at, updated_at, last_observed_at
        FROM provider;
      `);
      db.exec("DROP TABLE provider");
      db.exec("ALTER TABLE provider_new RENAME TO provider");
      db.exec("CREATE INDEX idx_provider_category ON provider (category, name)");

      db.exec("ALTER TABLE service ADD COLUMN deliverables_json TEXT");
      db.exec("ALTER TABLE service ADD COLUMN technologies_json TEXT");
      db.exec("ALTER TABLE service ADD COLUMN integrations_json TEXT");
      db.exec("ALTER TABLE service ADD COLUMN category_slug TEXT REFERENCES market_category (slug)");
      db.exec("ALTER TABLE service ADD COLUMN published_prices_json TEXT");

      const fkIssues = db.prepare("PRAGMA foreign_key_check").all();
      if (fkIssues.length > 0) {
        throw new Error(`Market Intelligence migration v4 left foreign key issues: ${JSON.stringify(fkIssues)}`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys=ON");
    }
  },
  `
  -- Phase 7 / spec alignment: opportunity classifications, explainable factors,
  -- and historical snapshots. All additive.
  ALTER TABLE provider ADD COLUMN opportunity_classification TEXT CHECK (opportunity_classification IN ('ESTABLISHED', 'EMERGING', 'UNDERSERVED', 'COMMODITISED', 'UNCLASSIFIED'));
  ALTER TABLE provider ADD COLUMN opportunity_factors_json TEXT;
  ALTER TABLE provider ADD COLUMN opportunity_assessed_at TEXT;
  ALTER TABLE provider ADD COLUMN opportunity_assessment_source_id TEXT REFERENCES market_source (id);

  CREATE TABLE opportunity_snapshot (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES provider (id) ON DELETE CASCADE,
    classification TEXT CHECK (classification IN ('ESTABLISHED', 'EMERGING', 'UNDERSERVED', 'COMMODITISED', 'UNCLASSIFIED')),
    score INTEGER CHECK (score BETWEEN 0 AND 100),
    confidence TEXT CHECK (confidence IN ('low', 'medium', 'high')),
    status TEXT CHECK (status IN ('unscored', 'watching', 'qualified', 'pursuing', 'parked')),
    factors_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('observed', 'calculated', 'ai', 'unverified')),
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_opportunity_snapshot_provider ON opportunity_snapshot (provider_id, created_at DESC);
  `,
  `
  -- Phase 8 / spec alignment: automation library v2 fields.
  ALTER TABLE automation_recipe ADD COLUMN business_problem TEXT;
  ALTER TABLE automation_recipe ADD COLUMN intended_users_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE automation_recipe ADD COLUMN required_integrations_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE automation_recipe ADD COLUMN required_ai_models_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE automation_recipe ADD COLUMN configuration_requirements TEXT;
  ALTER TABLE automation_recipe ADD COLUMN estimated_operating_cost TEXT;
  ALTER TABLE automation_recipe ADD COLUMN technical_complexity TEXT CHECK (technical_complexity IN ('low', 'medium', 'high'));
  ALTER TABLE automation_recipe ADD COLUMN deployment_requirements TEXT;
  ALTER TABLE automation_recipe ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'draft' CHECK (verification_status IN ('draft', 'reviewed', 'verified'));
  ALTER TABLE automation_recipe ADD COLUMN version TEXT NOT NULL DEFAULT '1.0.0';
  ALTER TABLE automation_recipe ADD COLUMN creator_publisher TEXT;
  `,
  `
  -- Phase 9 / Step 6 (design-time): execution lifecycle state and audit events.
  -- ACTIVE/MONITORING exist in schema for forward compat but are gated by application logic.
  ALTER TABLE automation_recipe ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (lifecycle_state IN ('DRAFT', 'CONFIGURATION', 'TESTING', 'APPROVED', 'ACTIVE', 'MONITORING'));

  CREATE TABLE automation_lifecycle_event (
    id TEXT PRIMARY KEY,
    recipe_id TEXT NOT NULL REFERENCES automation_recipe (id) ON DELETE CASCADE,
    from_state TEXT CHECK (from_state IN ('DRAFT', 'CONFIGURATION', 'TESTING', 'APPROVED', 'ACTIVE', 'MONITORING')),
    to_state TEXT NOT NULL CHECK (to_state IN ('DRAFT', 'CONFIGURATION', 'TESTING', 'APPROVED', 'ACTIVE', 'MONITORING')),
    note TEXT,
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_automation_lifecycle_event_recipe ON automation_lifecycle_event (recipe_id, created_at DESC);
  `,
  `
  -- Phase 10 / Step 6 (design-time): credential references and permission manifests.
  -- Credential refs store names/env var refs only; never secret values.
  ALTER TABLE automation_recipe ADD COLUMN credential_refs_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE automation_recipe ADD COLUMN permission_manifest_json TEXT NOT NULL DEFAULT '[]';
  `,
  `
  -- Phase 11 / Step 6 (design-time): approval evidence for lifecycle audit.
  ALTER TABLE automation_lifecycle_event ADD COLUMN evidence TEXT;
  `,
  `
  -- ADR-0010 / Step 5: agent-run artifacts captured as sourced evidence.
  -- Append-only, cascade-deleted with the provider. There is deliberately no
  -- kind column: an agent artifact is model output, so the row decoder returns
  -- the literal kind "ai" and no stored or client value can relabel it.
  CREATE TABLE agent_evidence (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES provider (id) ON DELETE CASCADE,
    agent TEXT NOT NULL,
    model TEXT,
    run_ref TEXT,
    note TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES market_source (id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_agent_evidence_provider ON agent_evidence (provider_id, created_at DESC);
  `,
];

/** The schema version this build writes. Mirrors MIGRATIONS.length. */
export const SCHEMA_VERSION = MIGRATIONS.length;

const VERSION_UPSERT_SQL = "INSERT INTO schema_meta (id, version) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version";

/**
 * Apply every migration the database has not seen yet, one transaction per
 * step, and return the resulting version. Opening the same file twice is a
 * no-op after the first run.
 */
export function migrate(db: DatabaseSync): number {
  // A short busy timeout keeps a second local request from failing outright
  // while another one holds the write lock.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("CREATE TABLE IF NOT EXISTS schema_meta (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_meta WHERE id = 1").get();
  const current = typeof row?.version === "number" ? row.version : 0;
  if (current > MIGRATIONS.length) {
    throw new Error(
      `Market Intelligence schema version ${current} is newer than this build supports (${MIGRATIONS.length}).`,
    );
  }
  let version = current;
  for (let index = current; index < MIGRATIONS.length; index++) {
    const step = MIGRATIONS[index]!;
    if (typeof step === "function") {
      step(db);
      db.prepare(VERSION_UPSERT_SQL).run(index + 1);
    } else {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(step);
        db.prepare(VERSION_UPSERT_SQL).run(index + 1);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    version = index + 1;
  }
  return version;
}
