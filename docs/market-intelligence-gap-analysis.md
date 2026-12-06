# Market Intelligence Workstation - Gap Analysis (against spec)

**Branch:** `feat/market-intelligence-mvp`  
**Baseline commits:** `0dea2e4` (P1), `2d7b512` (P2), `007761e` (P3-4), `15ca90e` (P5-6)  
**Date:** 2026-05

## Already implemented (MVP)

- Local SQLite intelligence store in sandbox `.authenik8/market-intelligence.db`, forward-only migrations v1-v3, lazy `node:sqlite`, per-request open/migrate/close.
- Provenance-first capture: provider/service/observation records require source (`manual|feed`), http(s) URLs validated.
- Provider/service/observation model (Phase 1), opportunity score/confidence/status/rationale observations (Phase 2), Build-in-Studio composer prefill (Phase 3), workspace summary panel (Phase 4), local automation recipes (Phase 5), execution handoff JSON export with no remote execution/no secret values (Phase 6).
- Studio integration: Research dialog, sidebar nav entry, palette entry, focus/Escape handling, textContent rendering.

## Key spec gaps

### P0/P1 foundations
- **Category taxonomy mismatch.** Spec: 6 named categories (Business workflow automation, AI agents and chatbots, CRM and sales automation, Marketing automation, Data and research automation, Custom AI applications), extensible, not hardcoded in frontend. Current: 6 different IDs hardcoded in TS const + SQL CHECK + frontend.
- **Provider model incomplete.** Spec wants marketplace, public profile URL, display name/username, country, public rating, review count, total completed orders, published skills, profile description, response time. Current has name/category/website/description + opportunity fields.
- **Service model incomplete.** Spec wants title, description, published package prices, deliverables, technologies, integrations, category, public service URL, observation timestamp. Current has name/description/pricingModel/priceNote/url.
- **Observation/history model narrow.** Need provider/service observation timestamps and field-level history visible for spec fields; keep provider/service separate.
- **Marketplace source abstraction/manual URL research support.** Partial (source kind manual/feed exists) but no marketplace/source registry entity, no manual URL research record workflow beyond capture form.

### P2 opportunity intelligence
- **Classification model mismatch.** Spec requires ESTABLISHED/EMERGING/UNDERSERVED/COMMODITISED, evidence-based, explainable. Current status is unscored/watching/qualified/pursuing/parked.
- **Explainable scoring factors missing.** No factor breakdown, no observed/calculated/AI interpretation/unverified distinction.
- **Historical snapshots missing.** No snapshot entity for change-over-time.
- **No evidence-backed report generation.**

### P3 Studio integration
- **Build-from-opportunity is prefill only.** Spec expects implementation plan, integration/credential identification, Authenik8 integration, tests, export/deploy prep. Current prefill is a start; deeper builder integration needs careful scoping.

### P4 Business Workspace
- **No separate Business Workspace experience.** Spec wants business-focused discovery, NL problem description, recommendations, configuration/testing/activation/monitoring. Current: only Research dialog. **Partial:** Business/Builder mode switch, per-mode sidebar and palette entry points, problem description with Research/Build prefill, and recommendation cards with Inspect/Plan/Build are in place. The stated problem now flows into the build/plan brief, labeled as user input rather than evidence. Still open: configuration/testing/activation/monitoring stages beyond design-time lifecycle states.

### P5 Automation Library
- **Recipes are MVP, not full spec library.** Missing: Use automation / Customise automation actions, business problem, intended users, required integrations/models/config, estimated operating costs, technical complexity, deployment requirements, verification status, version, creator/publisher. No template versioning/publishing/verification flow.

### P6 Execution
- **Lifecycle missing.** Spec wants DRAFT→CONFIGURATION→TESTING→APPROVED→ACTIVE→MONITORING, credential management, permissions, execution logs, retry, usage tracking, deactivation, version management. Current: handoff export only (correctly no remote execution). Hosted execution remains out of safe MVP scope without major trust-boundary work.

### Cross-cutting
- **Two experiences / navigation not implemented.** No Workspace/Intelligence/Build/Manage nav model; no Business/Builder mode adaptation. **Partial:** Business/Builder mode adaptation and per-mode entry points are done (sidebar buttons, palette entries, mode-aware `openIntelligence`); a top-level Workspace/Intelligence/Build/Manage nav model is still open.
- **Tenant/org entities missing.** Spec suggests User/Organisation/Workspace/Membership etc. Requires careful inspection before schema/auth changes; current Studio is local single-user desktop. **Inspection done:** see [market-intelligence-tenancy-inspection.md](./market-intelligence-tenancy-inspection.md) (research only; no schema/auth change).
- **Market intelligence agent not implemented.** No dedicated research/classification/report agent. **Closed:** `/api/agent` now takes a `market-intelligence` profile with its own research/classification/report preamble (label every claim observed/calculated/AI interpretation/unverified, never fabricate or scrape, never confirm demand), the Research dialog runs it from the provider record and streams the output back, and a successful run's output feeds the ADR-0010 capture path as sourced, AI-kind evidence.
- **Security/audit gaps.** Source attribution exists; need clearer observed/calculated/AI/unverified labels, audit logging, secret redaction in exports/logs, untrusted-input handling.

## Implementation sequence (incremental)

1. **Spec-aligned data model v4+ (ADR):** category taxonomy migration, richer provider/service fields, extensible categories, observation support, source/marketplace metadata; keep forward-only migrations and provenance.
2. **Opportunity intelligence v2:** four spec classifications + explainable evidence factors + observed/calculated/AI labels + snapshot/history support.
3. **Automation library v2:** template-like fields, verification status, version, Use/Customise actions, safer lifecycle states (design-time only unless explicitly approved).
4. **Workspace UX:** Builder/Business entry points inside Studio, spec-aligned navigation, evidence/source display, opportunity-to-build flow improvements. **Status:** entry points, evidence/source display (origin + source URL on record, service, history, and recommendation rows), and opportunity-to-build flow (Plan/Build actions carrying the stated problem) done; top-level spec nav model still open.
5. **Agent/reporting:** structured evidence-backed reports and build planning, clearly labeled AI interpretation. **Status:** reports and build planning shipped with P2/P3; the dedicated Market Intelligence agent (profile-gated preamble on `/api/agent`, run from the provider record, output citable as ADR-0010 evidence) is in place.
6. **Execution lifecycle design (ADR first):** design-only/config/test states before any active execution; no hosted remote execution without separate trust-boundary approval. **Status:** ADR-0009 drafted (design-only; no runtime execution enabled).

## Constraints

- Preserve existing Studio behavior and BYOK/OpenRouter model.
- No fabricated marketplace data; no unverified demand claims.
- No remote hosted execution in this pass.
- No destructive/financial automation without explicit user authorization.
- Branch-first, small tested changes, ADR for data-model/trust boundary changes.