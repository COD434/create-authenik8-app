# ADR-0009: Automation Execution Lifecycle (Design-First)

## Status
Proposed (2026-05, Spec alignment step 6 - design only)

## Context
Spec section 6 requires automations to move through `DRAFT → CONFIGURATION → TESTING → APPROVED → ACTIVE → MONITORING`, with credential management, permission scopes, execution logs, retry/failure handling, usage tracking, deactivation, and version management. Current Studio supports handoff export only (no remote execution), which is the correct MVP boundary.

## Decision

### Lifecycle states
- **DRAFT**: template/plan exists; no credentials bound; no execution.
- **CONFIGURATION**: user binds required integrations, env/secret references, and parameters; validation only; no external side effects beyond connectivity checks explicitly authorized by user.
- **TESTING**: explicit user-initiated test run in a constrained environment; dry-run preferred; external side effects require explicit per-action confirmation and are logged.
- **APPROVED**: configuration + test evidence reviewed; activation requires explicit user authorization.
- **ACTIVE**: scheduled or triggered execution enabled only for approved automations; every run logged; kill-switch available.
- **MONITORING**: runtime health, usage, failures, retries, and drift observed; anomalies can auto-pause to APPROVED/CONFIGURATION.

Invalid transitions are rejected. Every transition records actor, timestamp, reason, and evidence reference.

### Credential and secret handling
- Secrets never stored in intelligence DB/report/export. Store only secret *references* (env var names, vault key IDs, provider connection IDs).
- Credentials bound per workspace/automation, least-privilege scopes, rotation metadata, and explicit user authorization before first use.
- Exports/handoffs include env *names/checklists* only, never values.

### Permissions and audit
- Per-automation permission manifest: integrations, data domains, actions (read/write/send/spend/delete), schedule/trigger rights.
- Destructive or financial actions require explicit user authorization at configuration and before execution; no silent escalation.
- Append-only audit log: transition, actor, credential reference used, action type, target system, result, redacted input/output summary, correlation/run ID.

### Execution model (gated)
- **Current allowed:** local handoff/export, Studio composer prefill, deterministic report/plan generation.
- **Future gated:** any remote/hosted execution requires separate trust-boundary ADR, threat model, sandboxing/isolation design, secret broker, rate limits, kill switch, and explicit product approval. Not implemented in this step.

### Failure/retry/deactivation
- Retries bounded, idempotency keys required for side-effecting actions.
- Failure classes: config/auth/transient/permanent/policy-denied. Policy-denied and destructive failures halt for review.
- Deactivation immediate; ACTIVE automations can be paused by user or policy engine.

### Versioning
- Immutable automation versions; ACTIVE points to an approved version. Edits create new DRAFT version; re-approval required before activation.

## Consequences
- Positive: clear safe path from design to monitored execution; strong audit/secret boundaries.
- Positive: aligns with spec lifecycle without enabling unsafe remote execution.
- Negative: requires substantial implementation work (state machine, audit log, credential broker, sandbox) before ACTIVE.
- Negative: local-only Studio needs workspace/identity model decisions before multi-user approvals.

## Implementation plan (after this ADR)
1. Add execution lifecycle schema (automation version, state, transitions, run log, permission manifest, secret refs) behind ADR-gated migrations.
2. Implement DRAFT/CONFIGURATION/TESTING/APPROVED as local design-time states with audit records.
3. Build credential reference model and connection checks (no secret values persisted).
4. Only after separate trust-boundary approval: sandboxed runner, ACTIVE/MONITORING, scheduler/trigger runtime.

## Boundary Checklist
- [x] ADR-first for trust-boundary/lifecycle design.
- [x] No hosted remote execution enabled.
- [x] No secrets in exports/reports/DB.
- [x] Destructive/financial actions require explicit user authorization.
- [x] Audit log and permission manifest required before active execution.
