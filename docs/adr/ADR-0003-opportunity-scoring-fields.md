# ADR-0003: Opportunity Scoring Fields on Providers

## Status
Accepted (2026-05, Phase 2 MVP)

## Context
Phase 1 (ADR-0002) captures providers, services, and sourced observations but gives the user no way to rank or track which providers are worth pursuing. The Phase 2 goal is opportunity scoring: help the user decide where to focus, without building from an opportunity yet.

## Decision
- **Extend `provider` with four nullable assessment fields** via forward-only migration v2: `opportunity_score` (INTEGER 0-100), `opportunity_rationale` (TEXT), `opportunity_confidence` (`low|medium|high` CHECK), `opportunity_status` (`unscored|watching|qualified|pursuing|parked` CHECK). Null means not assessed.
- **Reuse the observation model for attribution.** Score/rationale/confidence/status are added to `PROVIDER_OBSERVABLE_FIELDS`; recording them creates an observation with source, preserving history the same way category/website/description do. No identifier is built from input; each field maps to a fixed prepared UPDATE.
- **Sort by opportunity in the API.** Provider list ordering is `score IS NULL, score DESC, name` so scored opportunities surface first; category filter still applies.
- **No new entity, no build flow.** Opportunities are an assessment of a captured provider, not a separate record and not a Studio build trigger (Phase 3).

## Consequences
- Positive: small schema delta, full provenance/history through the existing observation path, simple UI/API.
- Positive: migration is additive; old rows read as unscored.
- Negative: score is a single integer, not a rubric; rationale/confidence carry the nuance. Revisit if users need weighted criteria.
- Negative: status vocabulary is fixed by CHECK + const array; adding a status requires a migration.

## Revisit If
- users need multi-criteria scoring or score breakdowns;
- opportunities must attach to services or cross-provider comparisons;
- Phase 3 needs a first-class opportunity entity for build handoff.

## Boundary Checklist
- [x] Data model change recorded (provider assessment columns, migration v2).
- [x] Trust boundary unchanged: same localhost Studio, same mutation guard, same source-required writes.
- [x] No scraping; every assessment records a source.
- [x] Forward-only migration; additive columns only.

## Output Contract
- Provider summary/detail includes `opportunityScore`, `opportunityRationale`, `opportunityConfidence`, `opportunityStatus`.
- `POST /api/intelligence/providers/:id/observations` accepts the four opportunity fields with value validation.
- UI shows score/status and allows recording a sourced opportunity observation; list surfaces scored providers first.
