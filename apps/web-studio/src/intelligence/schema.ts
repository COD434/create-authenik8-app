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

const MIGRATIONS: readonly string[] = [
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
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(step);
      db.prepare(VERSION_UPSERT_SQL).run(index + 1);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    version = index + 1;
  }
  return version;
}
