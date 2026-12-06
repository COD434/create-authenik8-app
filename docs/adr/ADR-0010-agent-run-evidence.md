# ADR-0010: Agent-Run Evidence Artifacts (AI-Kind, Sourced)

## Status
Accepted (2026-05, Spec alignment step 5 — agent evidence)

## Context
The gap analysis lists *"Market intelligence agent not implemented. No dedicated
research/classification/report agent."* Step 5 already shipped reports, labeled
evidence kinds, and a form that records a labeled AI interpretation against a
provider (`POST /providers/:id/assessment` with `kind: "ai"`).

What is still missing is a home for **agent-run output**: the text a Studio or
subagent run produces while researching a provider. Today it has nowhere safe to
go:

- `observation` rows are field/value pairs that **update a provider column**
  (`PROVIDER_FIELD_UPDATES`), so free text does not fit and there is no column
  to write.
- `opportunity_snapshot` is a point-in-time *assessment* (classification/score/
  confidence/status); stuffing an agent note in there would falsify history.
- The AI interpretation assessment overwrites the provider's current assessment
  fields, so it is the wrong sink for a note.

Storing this anywhere requires a schema change, and the canon requires an ADR
before schema work (ADR-0002 established that rule for this store).

## Decision

### New append-only table (migration v12)
```sql
CREATE TABLE agent_evidence (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES provider (id) ON DELETE CASCADE,
  agent TEXT NOT NULL,          -- e.g. "Studio build agent", "Explorer subagent"
  model TEXT,                   -- optional model label, never a key
  run_ref TEXT,                 -- opaque run/session reference; never a path
  note TEXT NOT NULL,           -- verbatim artifact text, 1..2000 chars
  source_id TEXT NOT NULL REFERENCES market_source (id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_agent_evidence_provider ON agent_evidence (provider_id, created_at DESC);
```

- **Provenance is mandatory**, same as every other write: `source_id` is
  required by the API and rejected when absent.
- **Append-only.** No update or delete-by-content path; rows are removed only
  with their provider (FK cascade), matching `opportunity_snapshot`.
- **`kind` is not a column.** An agent-run artifact *is* model output, so the
  row decoder returns the literal `kind: "ai"`. Nothing stored or sent by a
  client can relabel agent text as observed fact (A8-SEC-03: do not trust the
  client to label itself honestly).
- `run_ref` is validated against a fixed pattern and is never used to build a
  path, so it cannot become a traversal primitive.

### Store and API
- `src/intelligence/store.ts` stays the only SQL owner (ADR-0002); rows are
  decoded in `src/intelligence/rows.ts` (`toAgentEvidence`).
- `GET  /api/intelligence/providers/:id/agent-evidence` → `{ evidence }`
- `POST /api/intelligence/providers/:id/agent-evidence` with
  `{ agent, model?, runRef?, note, source }` → `201 { evidence }`.
  A missing provider is `404`; a missing source or an out-of-range note is `400`.
- The local mutation guard in `handle()` already applies to the POST.

### Report and UI
- `buildProviderReport(detail, snapshots, agentEvidence)` gains an
  *"Agent-run artifacts (AI interpretation, not confirmed fact)"* section when
  evidence exists, and collects the artifact sources into the report's source
  list.
- The Research dialog shows the artifacts on the provider detail with an
  explicit "AI interpretation, not confirmed fact" cue, and offers a capture
  block prefilled from the last agent run's output (`#agent-output`).

## Consequences
- Positive: agent output becomes citable, sourced, labeled evidence instead of
  ephemeral terminal text, closing the Step 5 loop (brief → run → captured
  evidence → report → composer prompt).
- Positive: no existing table or reader changes; the migration is additive.
- Negative: one more table and endpoint to keep provenance-correct; the report
  signature grows a third argument.
- Negative: capturing is manual (user action), not automatic — deliberate, so no
  run can silently write to the intelligence store.

## Boundary Checklist
- [x] Data model change with a forward-only, additive migration (v12).
- [x] Every artifact carries required source attribution; no fabrication — the
      note is stored verbatim and labeled as AI interpretation.
- [x] Evidence kind is structural (`"ai"`), not client-supplied.
- [x] No secrets guidance change: artifacts are user-supplied text; the UI warns
      not to paste secret values.
- [x] No remote execution, scraping, or scheduler added.
- [x] Existing Studio behavior preserved (additive API only).

## Revisit If
- artifacts need to be machine-ingested by a hosted agent (then provenance must
  include a verified run identity, which needs the actor model in
  `docs/market-intelligence-tenancy-inspection.md`);
- artifact volume requires retention/pruning rules.
