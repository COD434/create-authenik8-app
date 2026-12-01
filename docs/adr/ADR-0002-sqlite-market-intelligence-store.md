# ADR-0002: SQLite local store for Market Intelligence (and its trust boundary)

## Context

Phase 1 of the Market Intelligence & AI Automation Workstation adds persistent
market records (providers, services, their sources, and historical
observations) to Authenik8 Studio. Today Studio persists only JSONL session
logs under the sandbox's `.authenik8/` directory; there is no relational store,
no schema versioning, and no data-model ADR beyond ADR-0001.

Three constraints shape the choice:

1. **Packaging.** The Windows package (`scripts/package-windows-studio.mjs`)
   vendors only `zod` plus the host `node.exe`. A native driver such as
   `better-sqlite3` would change that contract and require build tooling on
   every user machine.
2. **Runtime matrix.** CI runs Studio's compatibility job on Node 22.12.x while
   the quality job runs Node 24. `node:sqlite` is a stable builtin on Node 24
   but still gated behind `--experimental-sqlite` on Node 22.5–22.12.
3. **Trust boundary.** Studio is a single-user localhost app. Adding the first
   real database is a data-model change, which the canon requires an ADR for
   before schema work.

## Decision

- **Store: SQLite file per sandbox**, at `<sandboxRoot>/.authenik8/market-intelligence.db`.
  `.authenik8/` is already excluded from preview, export, file tools, and
  publish, so market data follows the same local-only contract as session logs.
- **Driver: built-in `node:sqlite` (`DatabaseSync`), zero dependencies.**
  The module is loaded through a **lazy `import("node:sqlite")` inside the
  intelligence feature** — never a static import at Studio boot. On runtimes
  where the builtin is unavailable or gated, the feature returns a clear
  `503` with an actionable message ("requires Node 22.5+ with
  `--experimental-sqlite`, or Node 23+") instead of crashing the server. Every
  other Studio feature keeps working without it.
- **Schema: forward-only, versioned migrations** applied inside the open path,
  recorded in a `schema_meta` table (`PRAGMA user_version` as the fast path).
  Migrations only add; a future incompatible change writes a new version and a
  copy-and-swap, never an in-place destructive rewrite (A8-DATA-06).
- **Provenance is mandatory.** Every provider and service row carries a
  `source_id` foreign key to a `market_source` row (name, optional URL,
  retrieved-at, kind `manual` | `feed`). The API rejects any record created
  without a source. Nothing in this feature scrapes: sources are captured
  manually by the user (Phase 1) or by permitted integrations later.
- **Writes are parameterized and transactional.** All statements go through
  `prepare()` with bound parameters; identifiers are never interpolated
  (A8-DATA-07). Create + initial observation rows commit in one transaction
  (A8-DATA-05).
- **Single data owner.** `src/intelligence/store.ts` is the only module that
  touches the database. Routes call store functions; no route builds SQL.

## Consequences

Easier: market records survive restarts, support history and attribution from
day one, and ship with no new npm dependency or packaging change.

Harder: the feature has a runtime capability check that can fail on old Node;
tests must tolerate a missing builtin; schema changes now require a migration
step and an ADR-level review.

Accepted: local single-user data with no tenancy — any future multi-user or
hosted model re-opens this ADR as a new trust boundary.

## Revisit if

- Studio gains a hosted/multi-user deployment (then the store moves server-side
  with real authz and this ADR is superseded).
- The Windows compatibility floor moves past Node 22, at which point the lazy
  load can become a static import and the 503 path can be deleted.
- Write volume or query needs outgrow SQLite (then evaluate a dedicated
  service, not a second store).

## Boundary checklist

- One writer per business fact: the store module owns all SQL; routes own HTTP
  validation; the UI owns no data logic.
- Cross-context calls go through an explicit contract: routes depend on the
  store's typed functions only; the store depends on `node:sqlite` alone.
- Errors are defined at the boundary: an unsupported runtime is a typed
  `IntelligenceUnavailableError` mapped to 503; validation errors are 400 from
  zod schemas; a missing id is 404.
- The module can be tested without the real vendor or network: the store runs
  against a temp directory with no outbound calls.

## Output contract

1. **Decision:** local SQLite via lazy `node:sqlite`, file in `.authenik8/`,
   forward-only migrations, mandatory source attribution, parameterized
   transactional writes owned by one module.
2. **Map:** Studio server routes -> `intelligence/store.ts` -> `node:sqlite` ->
   `<sandbox>/.authenik8/market-intelligence.db`.
3. **Contracts:** `openIntelligenceStore(sandboxRoot)` returns typed CRUD
   functions (providers, services, observations, sources, categories); every
   read shape includes its `source`.
4. **ADR path:** `docs/adr/ADR-0002-sqlite-market-intelligence-store.md`
5. **Fitness functions:** store tests (attribution, migration idempotence,
   transactional create), route tests (400 without source, 404 unknown id,
   503 when the driver is missing), `npm run typecheck`, `npm test`.
6. **Risks:** Node 22.12 gating means the feature can be unavailable in CI's
   compatibility job — covered by an explicit capability check and a test that
   asserts the graceful failure, not by assuming the builtin exists.
