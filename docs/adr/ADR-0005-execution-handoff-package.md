# ADR-0005: Execution Handoff Package (No Hosted Execution)

## Status
Accepted (2026-05, Phase 6 MVP)

## Context
Phase 6 was labeled “hosted execution.” Running user workloads remotely from Studio is a hard trust boundary (authn/authz, secrets, isolation, billing, audit). The MVP needs to support handoff to an external runner without Studio executing remotely.

## Decision
- **Studio generates an execution handoff package; it does not execute remotely.** The package is a reviewed JSON artifact containing: provider/opportunity context (sourced), an env checklist of variable *names* only, a command plan, and explicit warnings. 
- **No secrets or secret values are included.** Env checklist lists names/placeholders and `required` flags; values must be supplied in the external runner. The API rejects/omits secret-like fields.
- **Local generation only.** Endpoint: `GET /api/intelligence/providers/:id/handoff`. Response is JSON for download/copy. No remote job submission, no credentials sent out.
- **Provenance included.** Package cites provider source and observation timestamps so the handoff is traceable.

## Consequences
- Positive: enables hosted/external execution workflows without taking on remote execution trust boundary.
- Positive: no secret exfiltration path added by Studio.
- Negative: user must run the package in their own runner; Studio provides no status/callback.
- Negative: command plan is advisory; external runner must review.

## Revisit If
- Authenik8 offers a first-class hosted runner with identity, isolation, secret storage, audit logs, and explicit user consent.

## Boundary Checklist
- [x] Trust boundary documented: Studio generates artifact, does not execute remotely.
- [x] No secret values in output; env checklist names only.
- [x] No remote network execution from Studio.
- [x] Sourced context included.

## Output Contract
- `GET /api/intelligence/providers/:id/handoff` returns `{ handoff: { version, generatedAt, provider, envChecklist, commandPlan, warnings, provenance } }`.
- UI offers “Export handoff package” action on provider detail; downloads/copies JSON. No remote run button.