# Tenant / Workspace / Membership Inspection (research only)

**Branch:** `feat/market-intelligence-mvp`
**Date:** 2026-05
**Status:** Research. No schema, API, or auth change is made by this note.

The gap analysis records *"Tenant/org entities missing. Spec suggests
User/Organisation/Workspace/Membership etc. Requires careful inspection before
schema/auth changes; current Studio is local single-user desktop."* This note is
that inspection: what exists today, where the boundaries are, and what a
spec-aligned tenancy model would have to touch. It exists so the next data-model
change starts from evidence instead of assumption.

## 1. What exists today

### 1.1 Web Studio has no identity at all

- `apps/web-studio/src/server.ts` binds `127.0.0.1` only and gates state-changing
  requests with `isTrustedLocalMutation()` (`src/http.ts:82`): loopback Host
  validation (closes DNS rebinding), `sec-fetch-site: cross-site` rejection, and
  same-origin `Origin` check. There is no login, no session cookie, no bearer
  token, no user table.
- The `X-OpenRouter-Key` header is the only credential Studio itself holds,
  passed per request and never stored (`server.ts:41-43`). The agent route
  additionally accepts *no* credential: a keyless run forwards nothing and
  rides on provider logins OpenCode has stored on the host
  (`opencode auth login`), which Studio can neither see nor revoke.
- `.authenik8/session.jsonl` and `.authenik8/sessions/` are **conversations, not
  auth sessions** (`src/session-store.ts:11-16`): "Multiple local conversations
  per sandbox." They carry no actor identity.
- Every route handler therefore has no actor to authorize. Authorization today is
  *locality*: if the request came from this machine's Studio page, it is allowed.

### 1.2 The intelligence store has no ownership columns

`src/intelligence/schema.ts` tables: `market_source`, `provider`, `service`,
`observation`, `automation_recipe`, `market_category`, `opportunity_snapshot`,
`automation_lifecycle_event`, `schema_meta`. None carries `owner_id`,
`workspace_id`, `tenant_id`, or `created_by`. Confirmed by grep across the whole
`src/` tree: the only `workspace` symbol in the feature is `WorkspaceSummary`,
a **read-only aggregate** (`src/intelligence/types.ts:256-266`), and the only
`member`/`owner` hits are unrelated.

Scope is defined by *file location*, not identity: the store is one SQLite file
per sandbox at `<sandboxRoot>/.authenik8/market-intelligence.db`
(ADR-0002). Two sandboxes are two isolated datasets; one sandbox is one shared,
unowned dataset.

### 1.3 Authenik8 Core (generated projects) models users, not organisations

Generated apps (`templates/fullstack/apps/api/prisma/schema.prisma`) have
`User` (with `role: USER | ADMIN`, `status`), `OAuthAccount`, `Session`
(`coreSessionId`, `refreshHash`, `expiresAt`, `revokedAt`), `Project` (**`ownerId`
→ User**, no tenant), `PasswordResetToken`, `EmailVerificationToken`,
`AuditEvent`. The `express-auth+` template is the same shape via
`src/auth/identity.adapter.ts`. There is **no `Organisation`, `Workspace`, or
`Membership` model anywhere in the repo** — the only two hits for those words in
docs are this gap line and ADR-0008's "not yet ... across tenant workspaces".

`authenik8-core` does expose the *primitives*: `requireRole`,
`requirePermission`, `requireScope`, and **`requireTenant`** compose
authorization policies (`docs/authenik8-core.md:44`), and `requireAdmin` checks
`role: "admin"`. Nothing in the templates or Studio calls `requireTenant` — the
capability exists in the engine, the entity does not exist in any schema.

### 1.4 Canon and ADRs already bracket this

- **ADR-0002** states the trust boundary explicitly: *"Studio is a single-user
  localhost app"* and *"Accepted: local single-user data with no tenancy — any
  future multi-user or hosted model re-opens this ADR as a new trust boundary."*
- **ADR-0006** lists "multi-tenant org/workspace ownership is added (needs
  ownership columns and authz boundaries)" under *Revisit If*.
- **A8-SEC-02** (`packages/engineering-canon/canon/rules/50-security.md`): check
  subject, **tenant**, owner, and action server-side; deny by default. Smell:
  *"A tenant ID comes from the request body."*
- `templates/THREAT_MODEL.md:121`: Authenik8 authenticates; the application must
  still enforce object-level authorization, ownership, and tenant isolation.

## 2. Gap table

| Spec concept | Studio today | Blocker for adding it |
| --- | --- | --- |
| User | None (local single user, implicit) | Studio would need an identity authority; it is explicitly *not* one (`src/integrations/errors.ts:8` — "never an identity authority: Authenik8 keeps users, sessions, OAuth") |
| Organisation / Membership | Does not exist anywhere | Requires a real actor model before `owner_id` means anything |
| Workspace (spec: Business Workspace) | `WorkspaceSummary` = read-only aggregate over one sandbox's rows; separate "Business Workspace" UX absent (gap P4) | Name collision: renaming the aggregate vs. introducing an entity must be decided, not improvised |
| Ownership / authz on intelligence rows | None; locality guard only | Every store query + route would need an actor-scoped policy (A8-SEC-02) |
| Multi-user data | One SQLite file per sandbox, unowned | Hosted/multi-user re-opens ADR-0002 as a new trust boundary |

## 3. Consequences of the current design (accepted, not accidental)

- **No IDOR is possible because there is no second identity.** Adding a user
  table without adding per-object ownership would *create* the A8-SEC-02 smell
  the canon names.
- **Data locality is the isolation boundary.** Moving the DB server-side (or
  sharing one sandbox between people) silently converts a per-machine dataset
  into a shared, unowned one.
- **Anything that looks like tenancy must arrive as an ADR first**, per ADR-0002
  and the canon's data-model rule — not as an additive `owner_id` column in a
  feature migration.

## 4. Recommended sequence (for a future, separately approved slice)

1. **Decide the actor source before any column.** Studio cannot mint identity;
   the candidate sources are (a) `authenik8-core` tokens from a generated
   project, (b) a local-only pseudo-actor, or (c) remain single-user and record
   the decision. Only (a) makes `requireTenant` meaningful.
2. **ADR first** (supersedes/extends ADR-0002's trust-boundary section): actor
   model, where the tenant ID comes from (never the request body — A8-SEC-02),
   and which store queries become actor-scoped.
3. **Schema only after the ADR**, as forward-only migrations: ownership columns
   on `provider` / `service` / `observation` / `automation_recipe`, plus
   uniqueness/deny-by-default rules. Every write path re-checked at execution.
4. **Workspace UX naming** decided alongside it, so `WorkspaceSummary` and a
   spec "Workspace" entity do not collide.

Explicitly out of scope for that slice, unchanged by this note: remote hosted
execution (still gated), and any change to the local-only data contract.

## 5. Verification of this note

- Grep for `tenantId|workspaceId|membership|ownerId|organizationId` across
  `*.ts`: only `templates/fullstack` project-ownership hits — none in
  `apps/web-studio`.
- Grep for `Organisation|Organization|Membership`: only this gap line and
  ADR-0008's consequence.
- `CREATE TABLE` list from `src/intelligence/schema.ts` shows no ownership
  column in any table.
- `docs/adr/ADR-0002` / `ADR-0006` / `ADR-0008` trust-boundary statements quoted
  verbatim above.
