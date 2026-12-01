# ADR-0006: Spec-Aligned Market Intelligence Data Model (Foundation)

## Status
Accepted (2026-05, Spec alignment step 1)

## Context
The Market Intelligence spec defines richer provider/service data, a six-category starting taxonomy that must be extensible, and evidence/provenance expectations. The MVP (ADR-0002/0003) used a small fixed schema with hardcoded category IDs and limited provider/service fields.

## Decision

### Categories become extensible data
- Add `market_category` table seeded with the six spec categories:
  - `business-workflow-automation` — Business workflow automation
  - `ai-agents-and-chatbots` — AI agents and chatbots
  - `crm-and-sales-automation` — CRM and sales automation
  - `marketing-automation` — Marketing automation
  - `data-and-research-automation` — Data and research automation
  - `custom-ai-applications` — Custom AI applications
- `provider.category` stores a category slug validated against `market_category` in the store/API. Frontend receives categories from API, not hardcoded.
- Migration maps legacy MVP slugs: `ai-models -> ai-agents-and-chatbots`, `infrastructure -> business-workflow-automation`, `payments -> crm-and-sales-automation`, `analytics -> data-and-research-automation`, `developer-tools -> business-workflow-automation`, `commerce -> custom-ai-applications`. Mapping is recorded in this ADR.

### Provider fields expanded (additive)
Add nullable columns: `marketplace`, `profile_url`, `display_name`, `country`, `public_rating`, `review_count`, `total_completed_orders`, `published_skills_json`, `profile_description`, `response_time`. Existing `name` remains the primary capture name; `display_name/profile_url` enrich it. No fabricated values.

### Service fields expanded (additive)
Add nullable columns: `deliverables_json`, `technologies_json`, `integrations_json`, `category_slug`, `published_prices_json`. Existing fields remain. `category_slug` optional, validated when present.

### Provenance/evidence
All new fields can be updated through sourced observations where appropriate. Existing observation model remains; field names are extended with fixed prepared statements.

## Consequences
- Positive: aligns storage with spec and makes categories extensible.
- Positive: existing data preserved via explicit mapping.
- Negative: SQLite table rebuild required to remove rigid category CHECK; migration must be careful and tested.
- Negative: UI/API need updates for richer fields; initial UI can progressively expose them.

## Revisit If
- multi-tenant org/workspace ownership is added (needs ownership columns and authz boundaries);
- category taxonomy requires hierarchy/localization.

## Boundary Checklist
- [x] Data model change with forward-only migration and legacy mapping.
- [x] No fabricated marketplace data; new fields nullable unless sourced.
- [x] Categories extensible via table/API; frontend not hardcoded.
- [x] Existing Studio behavior preserved.