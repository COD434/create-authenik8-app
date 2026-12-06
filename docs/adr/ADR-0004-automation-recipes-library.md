# ADR-0004: Local Automation Recipes Library

## Status
Accepted (2026-05, Phase 5 MVP)

## Context
Phase 1-4 capture market intelligence and surface opportunities, but users must manually retype common analysis/build prompts. Phase 5 adds an automation library so useful workflows can be reused.

## Decision
- **Store recipes in the existing local SQLite workspace DB** (`market-intelligence.db`) via forward-only migration v3. Table `automation_recipe`: id, name (unique case-insensitive), description, prompt, tags_json (JSON array string), source_id FK (provenance), created_at, updated_at.
- **Recipes are local, reviewed text - not background jobs.** No scheduler, no background execution, no remote trigger. "Run" means prefill the Studio composer with the recipe prompt for user review/send.
- **Provenance required.** Every recipe has a source (manual/feed) like other captured records.
- **Simple API:** list, get, create, delete. No execution endpoint.

## Consequences
- Positive: reuses existing SQLite/provenance patterns; low risk.
- Positive: user reviews prompt before sending.
- Negative: no scheduling/triggered automation; revisit in a future phase with explicit trust model.
- Negative: tags are a JSON string, not normalized; adequate for small local library.

## Revisit If
- recipes need scheduling, triggers, or unattended execution;
- library grows enough to need full-text search or sharing.

## Boundary Checklist
- [x] Data model change recorded (migration v3).
- [x] No background/remote execution; run action only prefills composer.
- [x] Source attribution required on create.
- [x] Forward-only additive migration.

## Output Contract
- API: `GET/POST /api/intelligence/automations`, `GET/DELETE /api/intelligence/automations/:id`.
- UI: Automation library section/panel in Research dialog, with create, browse, and "Run in Studio" (prefill composer).