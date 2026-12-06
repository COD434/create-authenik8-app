# ADR-0007: Opportunity Intelligence v2 (Spec Classifications & Evidence)

## Status
Accepted (2026-05, Spec alignment step 2)

## Context
Spec section 5 requires evidence-based opportunity classifications (ESTABLISHED, EMERGING, UNDERSERVED, COMMODITISED), explainable scoring factors, clear distinction between observed/calculated/AI-generated/unverified data, and historical snapshots.

## Decision
- **Classification enum:** `ESTABLISHED | EMERGING | UNDERSERVED | COMMODITISED | UNCLASSIFIED` stored on provider as `opportunity_classification` (nullable/UNCLASSIFIED default semantics via null).
- **Explainable factors:** `opportunity_factors_json` stores an array of factors `{ key, label, value, unit?, kind: "observed"|"calculated"|"ai"|"unverified", evidence?, sourceId? }`. No unsupported claims.
- **Assessment metadata:** `opportunity_assessed_at`, `opportunity_assessment_source_id` (nullable FK) to attribute who/what produced the assessment.
- **Historical snapshots:** new `opportunity_snapshot` table records point-in-time assessments (provider_id, classification, score, confidence, status, factors_json, summary, kind observed/calculated/ai, source_id, created_at). Snapshots are append-only.
- **No fabricated trend claims.** UI labels factor kind; AI interpretation is only shown when explicitly stored as `ai` with source/rationale.
- **Computation:** initial factor computation is deterministic/calculated from observed DB data (service count, observation recency/count, review/rating/order fields where present, pricing distribution from service prices). It is labeled `calculated`/`observed`.

## Consequences
- Positive: explainable, auditable opportunity assessments aligned to spec.
- Positive: snapshots enable change-over-time.
- Negative: factor computation is heuristic and limited by captured data; must be labeled clearly.
- Negative: AI-generated interpretations require explicit source/labeling; not auto-fabricated.

## Boundary Checklist
- [x] Data model change (forward-only migration v5).
- [x] Provenance/evidence required; no unverified claims presented as fact.
- [x] AI content labeled as interpretation when present.
- [x] No remote execution/scraping added.