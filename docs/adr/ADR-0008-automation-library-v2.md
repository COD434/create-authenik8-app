# ADR-0008: Automation Library v2 (Spec-Aligned Template Fields)

## Status
Accepted (2026-05, Spec alignment step 3)

## Context
Spec section 3C requires automation listings to support "Use automation" and "Customise automation", and to include business problem, intended users, required integrations/models, configuration requirements, estimated operating costs, technical complexity, deployment requirements, verification status, version, and creator/publisher. Phase 5 MVP stored minimal recipes.

## Decision
- **Extend `automation_recipe` (forward-only migration v6)** with nullable/additive fields: `business_problem`, `intended_users_json`, `required_integrations_json`, `required_ai_models_json`, `configuration_requirements`, `estimated_operating_cost`, `technical_complexity` (`low|medium|high`), `deployment_requirements`, `verification_status` (`draft|reviewed|verified` default `draft`), `version` (text, default `1.0.0`), `creator_publisher`.
- **No auto-verification.** AI-generated or user-created recipes default to `draft`; `verified` is an explicit sourced status change.
- **Two actions, same record:** UI exposes "Use automation" (business configuration prefill) and "Customise automation" (builder/freelancer prefill). Both prefill composer only; no background execution.
- **Versioning/publishing are metadata-first.** Full publish workflow/multi-workspace install is deferred; records carry version/verification/publisher fields now.

## Consequences
- Positive: aligns library records with spec without breaking existing recipes.
- Positive: clear business vs builder entry points.
- Negative: not yet full template publishing/installation lifecycle across tenant workspaces.

## Boundary Checklist
- [x] Forward-only additive migration.
- [x] Verification status defaults to draft; no auto-publish.
- [x] No background execution; actions prefill composer.
- [x] Source/provenance retained.