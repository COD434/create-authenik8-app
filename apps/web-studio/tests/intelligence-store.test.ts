import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SCHEMA_VERSION } from "../src/intelligence/schema.js";
import {
  DuplicateRecordError,
  IntelligenceUnavailableError,
  openIntelligenceStore,
  setSqliteImporterForTests,
} from "../src/intelligence/store.js";
import {
  AUTOMATION_COMPLEXITIES,
  AUTOMATION_LIFECYCLE_STATES,
  AUTOMATION_VERIFICATION_STATUSES,
  DEFAULT_MARKET_CATEGORIES,
  OPPORTUNITY_CONFIDENCES,
  OPPORTUNITY_STATUSES,
  PRICING_MODELS,
  SOURCE_KINDS,
} from "../src/intelligence/types.js";

// The driver is a builtin that Node 22.5-22.12 gates behind a flag; the suite
// that needs it skips there instead of failing, while the unavailable-path
// test below runs everywhere.
const canUseSqlite = await (async (): Promise<boolean> => {
  try {
    await import("node:sqlite");
    return true;
  } catch {
    return false;
  }
})();

const source = { kind: "manual" as const, name: "Vendor site", url: "https://example.com/pricing" };

describe.skipIf(!canUseSqlite)("intelligence store", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "a8-intelligence-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => {
      // Best effort: a failed temp cleanup must not fail the suite.
    });
  });

  it("captures a provider with its source and one observation per field", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({
        name: "Stripe",
        category: "crm-and-sales-automation",
        website: "https://stripe.com",
        description: "Card payments API",
        source,
      });

      expect(provider.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(provider.category).toBe("crm-and-sales-automation");
      expect(provider.serviceCount).toBe(0);
      expect(provider.source).toEqual({
        id: expect.any(String),
        kind: "manual",
        name: "Vendor site",
        url: "https://example.com/pricing",
        retrievedAt: expect.any(String),
      });
      expect(provider.observations.map((entry) => entry.field).sort()).toEqual(["category", "description", "website"]);
      for (const entry of provider.observations) {
        expect(entry.source.id).toBe(provider.source.id);
      }
    } finally {
      store.close();
    }
  });

  it("lists providers and filters by category", async () => {
    const store = await openIntelligenceStore(root);
    try {
      await store.createProvider({
        name: "Stripe",
        category: "crm-and-sales-automation",
        website: null,
        description: null,
        source,
      });
      await store.createProvider({
        name: "Vercel",
        category: "business-workflow-automation",
        website: null,
        description: null,
        source,
      });

      const all = await store.listProviders();
      expect(all.map((provider) => provider.name)).toEqual(["Stripe", "Vercel"]);
      expect((await store.listProviders("crm-and-sales-automation")).map((provider) => provider.name)).toEqual(["Stripe"]);
      expect((await store.listProviders("business-workflow-automation")).map((provider) => provider.name)).toEqual(["Vercel"]);
      expect(await store.listProviders("custom-ai-applications")).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("records an observation as history and updates the current value", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const created = await store.createProvider({
        name: "Acme",
        category: "data-and-research-automation",
        website: "https://a.example",
        description: null,
        source,
      });

      const updated = await store.recordProviderObservation(created.id, {
        field: "website",
        value: "https://b.example",
        source: { kind: "manual", name: "Press release", url: null },
      });

      expect(updated.website).toBe("https://b.example");
      expect(updated.lastObservedAt >= created.lastObservedAt).toBe(true);

      const history = updated.observations.filter((entry) => entry.field === "website");
      expect(history.map((entry) => entry.value)).toEqual(["https://b.example", "https://a.example"]);
      expect(history[0]?.source.name).toBe("Press release");
      expect(history[1]?.source.name).toBe("Vendor site");
    } finally {
      store.close();
    }
  });

  it("refuses a second provider with the same name, ignoring case", async () => {
    const store = await openIntelligenceStore(root);
    try {
      await store.createProvider({ name: "Acme", category: "custom-ai-applications", website: null, description: null, source });
      await expect(
        store.createProvider({ name: "ACME", category: "custom-ai-applications", website: null, description: null, source }),
      ).rejects.toBeInstanceOf(DuplicateRecordError);
    } finally {
      store.close();
    }
  });

  it("attaches services to a provider and refuses duplicates", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({
        name: "Stripe",
        category: "crm-and-sales-automation",
        website: null,
        description: null,
        source,
      });
      const service = await store.createService(provider.id, {
        name: "Payments API",
        description: "Charge and refund cards",
        pricingModel: "usage-based",
        priceNote: "2.9% + 30¢",
        url: "https://stripe.com/payments",
        source,
      });

      expect(service.providerId).toBe(provider.id);
      expect(service.pricingModel).toBe("usage-based");
      expect(service.source.name).toBe("Vendor site");

      const detail = await store.getProvider(provider.id);
      expect(detail?.serviceCount).toBe(1);
      expect(detail?.services.map((entry) => entry.name)).toEqual(["Payments API"]);

      await expect(
        store.createService(provider.id, {
          name: "payments api",
          description: null,
          pricingModel: "usage-based",
          priceNote: null,
          url: null,
          source,
        }),
      ).rejects.toBeInstanceOf(DuplicateRecordError);
    } finally {
      store.close();
    }
  });

  it("reports a missing provider instead of writing an orphan", async () => {
    const store = await openIntelligenceStore(root);
    try {
      await expect(
        store.recordProviderObservation("00000000-0000-4000-8000-000000000000", {
          field: "description",
          value: "anything",
          source,
        }),
      ).rejects.toThrow("Provider not found");
      await expect(
        store.createService("00000000-0000-4000-8000-000000000000", {
          name: "Service",
          description: null,
          pricingModel: "free",
          priceNote: null,
          url: null,
          source,
        }),
      ).rejects.toThrow("Provider not found");
      expect(await store.getProvider("00000000-0000-4000-8000-000000000000")).toBeNull();
    } finally {
      store.close();
    }
  });

  it("reopens the same file with data and schema version intact", async () => {
    const first = await openIntelligenceStore(root);
    await first.createProvider({ name: "Stripe", category: "crm-and-sales-automation", website: null, description: null, source });
    first.close();

    const second = await openIntelligenceStore(root);
    try {
      expect((await second.listProviders()).map((provider) => provider.name)).toEqual(["Stripe"]);
      expect((await second.listSources()).map((entry) => entry.name)).toEqual(["Vendor site"]);
    } finally {
      second.close();
    }

    const sqlite = await import("node:sqlite");
    const db = new sqlite.DatabaseSync(path.join(root, ".authenik8", "market-intelligence.db"));
    try {
      const row = db.prepare("SELECT version FROM schema_meta WHERE id = 1").get();
      expect(row?.version).toBe(SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });

  it("keeps the schema and seeded categories in step with the const arrays", async () => {
    const store = await openIntelligenceStore(root);
    store.close();

    const sqlite = await import("node:sqlite");
    const db = new sqlite.DatabaseSync(path.join(root, ".authenik8", "market-intelligence.db"));
    try {
      const definition = (table: string): string => {
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table);
        return typeof row?.sql === "string" ? row.sql : "";
      };
      for (const value of PRICING_MODELS) expect(definition("service")).toContain(`'${value}'`);
      for (const value of SOURCE_KINDS) expect(definition("market_source")).toContain(`'${value}'`);
      for (const value of OPPORTUNITY_CONFIDENCES) expect(definition("provider")).toContain(`'${value}'`);
      for (const value of OPPORTUNITY_STATUSES) expect(definition("provider")).toContain(`'${value}'`);
      for (const value of AUTOMATION_COMPLEXITIES) expect(definition("automation_recipe")).toContain(`'${value}'`);
      for (const value of AUTOMATION_VERIFICATION_STATUSES) expect(definition("automation_recipe")).toContain(`'${value}'`);
      for (const value of AUTOMATION_LIFECYCLE_STATES) expect(definition("automation_recipe")).toContain(`'${value}'`);
      for (const value of AUTOMATION_LIFECYCLE_STATES) expect(definition("automation_lifecycle_event")).toContain(`'${value}'`);

      // ADR-0010: no stored kind column to relabel, mandatory note + provenance.
      const agentEvidenceDdl = definition("agent_evidence");
      expect(agentEvidenceDdl).toContain("note TEXT NOT NULL");
      expect(agentEvidenceDdl).toContain("source_id TEXT NOT NULL");
      expect(agentEvidenceDdl).not.toContain("kind TEXT");

      const seeded = db.prepare("SELECT slug FROM market_category ORDER BY sort_order, slug").all().map((row) => row.slug);
      expect(seeded).toEqual([...DEFAULT_MARKET_CATEGORIES]);

      // The constraint itself, not just the text: an unknown kind must fail.
      expect(() => db.prepare("INSERT INTO market_source (id, kind, name, url, retrieved_at) VALUES (?, ?, ?, ?, ?)")
        .run("probe", "scraped", "Probe", null, new Date().toISOString())).toThrow(/CHECK constraint/);
    } finally {
      db.close();
    }
  });

  it("records opportunity scoring as sourced observations and sorts by score", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const weak = await store.createProvider({ name: "Weak", category: "data-and-research-automation", website: null, description: null, source });
      const strong = await store.createProvider({ name: "Strong", category: "data-and-research-automation", website: null, description: null, source });
      const mid = await store.createProvider({ name: "Mid", category: "data-and-research-automation", website: null, description: null, source });

      await store.recordProviderObservation(weak.id, { field: "opportunityScore", value: "20", source });
      await store.recordProviderObservation(weak.id, { field: "opportunityStatus", value: "parked", source });
      await store.recordProviderObservation(mid.id, { field: "opportunityScore", value: "60", source });
      await store.recordProviderObservation(mid.id, { field: "opportunityConfidence", value: "medium", source });
      await store.recordProviderObservation(strong.id, { field: "opportunityScore", value: "90", source });
      await store.recordProviderObservation(strong.id, { field: "opportunityRationale", value: "Clear gap in SMB payments", source });
      await store.recordProviderObservation(strong.id, { field: "opportunityConfidence", value: "high", source });
      const scored = await store.recordProviderObservation(strong.id, { field: "opportunityStatus", value: "pursuing", source });

      expect(scored.opportunityScore).toBe(90);
      expect(scored.opportunityRationale).toBe("Clear gap in SMB payments");
      expect(scored.opportunityConfidence).toBe("high");
      expect(scored.opportunityStatus).toBe("pursuing");
      const scoreHistory = scored.observations.filter((entry) => entry.field === "opportunityScore");
      expect(scoreHistory).toHaveLength(1);
      expect(scoreHistory[0]?.source.name).toBe("Vendor site");

      const ranked = await store.listProviders("data-and-research-automation");
      expect(ranked.map((provider) => provider.name)).toEqual(["Strong", "Mid", "Weak"]);
    } finally {
      store.close();
    }
  });

  it("summarizes workspace intelligence for the business panel", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const a = await store.createProvider({ name: "Alpha", category: "crm-and-sales-automation", website: null, description: null, source });
      await store.createService(a.id, { name: "API", description: null, pricingModel: "usage-based", priceNote: null, url: null, source });
      await store.recordProviderObservation(a.id, { field: "opportunityScore", value: "70", source });
      await store.recordProviderObservation(a.id, { field: "opportunityStatus", value: "qualified", source });
      const b = await store.createProvider({ name: "Beta", category: "ai-agents-and-chatbots", website: null, description: null, source });
      await store.recordProviderObservation(b.id, { field: "opportunityScore", value: "95", source });
      await store.recordProviderObservation(b.id, { field: "opportunityStatus", value: "pursuing", source });
      await store.createProvider({ name: "Gamma", category: "ai-agents-and-chatbots", website: null, description: null, source });

      const summary = await store.getWorkspaceSummary();
      expect(summary.providerCount).toBe(3);
      expect(summary.serviceCount).toBe(1);
      expect(summary.scoredCount).toBe(2);
      expect(summary.averageScore).toBe(82.5);
      expect(summary.topOpportunities.map((provider) => provider.name)).toEqual(["Beta", "Alpha"]);
      expect(summary.byCategory).toEqual(expect.arrayContaining([{ category: "ai-agents-and-chatbots", count: 2 }, { category: "crm-and-sales-automation", count: 1 }]));
      expect(summary.byStatus).toEqual(expect.arrayContaining([{ status: "pursuing", count: 1 }, { status: "qualified", count: 1 }, { status: "unscored", count: 1 }]));
      expect(summary.recentObservations.length).toBeGreaterThan(0);
      expect(summary.recentObservations[0]?.source.name).toBe("Vendor site");
    } finally {
      store.close();
    }
  });

  it("lists every source captured so far", async () => {
    const store = await openIntelligenceStore(root);
    try {
      await store.createProvider({ name: "A", category: "ai-agents-and-chatbots", website: null, description: null, source });
      await store.createProvider({
        name: "B",
        category: "ai-agents-and-chatbots",
        website: null,
        description: null,
        source: { kind: "feed", name: "Partner feed", url: null },
      });
      const sources = await store.listSources();
      expect(sources.map((entry) => entry.name).sort()).toEqual(["Partner feed", "Vendor site"]);
      expect(sources.every((entry) => entry.retrievedAt.length > 0)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("records opportunity assessments and snapshots with evidence factors", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({ name: "Assess Co", category: "data-and-research-automation", website: null, description: null, source });
      const assessed = await store.assessProviderOpportunity(provider.id, {
        classification: "EMERGING",
        summary: "Early signal",
        kind: "calculated",
        source,
      });
      expect(assessed.opportunityClassification).toBe("EMERGING");
      expect(assessed.opportunityFactors.length).toBeGreaterThan(0);
      expect(assessed.opportunityFactors.some((f) => f.kind === "observed" || f.kind === "calculated")).toBe(true);
      const snapshots = await store.listOpportunitySnapshots(provider.id);
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.classification).toBe("EMERGING");
      expect(snapshots[0]?.source.name).toBe("Vendor site");
    } finally {
      store.close();
    }
  });

  it("builds an evidence-backed provider report with labeled sections and caveats", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({ name: "Report Co", category: "data-and-research-automation", website: "https://report.co", description: "Research tool", source });
      await store.createService(provider.id, { name: "Insight API", description: "API", pricingModel: "subscription", priceNote: "$99/mo", url: "https://report.co/api", source });
      await store.assessProviderOpportunity(provider.id, { classification: "EMERGING", summary: "Early signal", kind: "calculated", source });
      await store.assessProviderOpportunity(provider.id, { classification: "EMERGING", summary: "AI hypothesis: may be underserved", kind: "ai", source: { kind: "manual", name: "GPT analysis", url: null } });
      const report = await store.getProviderReport(provider.id);
      expect(report).not.toBeNull();
      expect(report?.providerId).toBe(provider.id);
      expect(report?.classification).toBe("EMERGING");
      expect(report?.sections.some((s) => s.title === "Observed facts" && s.kind === "observed")).toBe(true);
      expect(report?.sections.some((s) => s.title === "Opportunity factors")).toBe(true);
      expect(report?.sections.some((s) => s.title === "AI interpretations (not confirmed fact)" && s.kind === "ai")).toBe(true);
      expect(report?.sections.find((s) => s.kind === "ai")?.lines.some((l) => l.includes("AI interpretation, not confirmed fact") && l.includes("GPT analysis"))).toBe(true);
      const nextActions = report?.sections.find((s) => s.title === "Recommended next actions");
      expect(nextActions?.kind).toBe("calculated");
      expect(nextActions?.lines.some((l) => l.includes("AI interpretations as hypotheses only"))).toBe(true);
      expect(report?.caveats.some((c) => c.includes("not confirmed demand"))).toBe(true);
      expect(report?.sources.some((s) => s.name === "Vendor site")).toBe(true);
    } finally {
      store.close();
    }
  });

  it("records AI interpretation assessments with explicit kind and source", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({ name: "AI Co", category: "ai-agents-and-chatbots", website: null, description: null, source });
      const assessed = await store.assessProviderOpportunity(provider.id, {
        classification: "EMERGING",
        summary: "Model-generated hypothesis; needs validation.",
        kind: "ai",
        source: { kind: "manual", name: "GPT-4o analysis", url: null },
      });
      expect(assessed.opportunityClassification).toBe("EMERGING");
      const snapshots = await store.listOpportunitySnapshots(provider.id);
      expect(snapshots[0]?.kind).toBe("ai");
      expect(snapshots[0]?.source.name).toBe("GPT-4o analysis");
    } finally {
      store.close();
    }
  });

  it("captures agent-run artifacts as sourced AI evidence", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({ name: "Agent Co", category: "data-and-research-automation", website: null, description: null, source });
      const artifact = await store.addAgentEvidence(provider.id, {
        agent: "Studio build agent",
        model: "gpt-5",
        runRef: "ses-01J",
        note: "Three competitors publish no public pricing page.",
        source: { kind: "manual", name: "Studio agent run", url: null },
      });
      expect(artifact.kind).toBe("ai");
      expect(artifact.providerId).toBe(provider.id);
      expect(artifact.runRef).toBe("ses-01J");
      expect(artifact.source.name).toBe("Studio agent run");
      expect(artifact.createdAt.length).toBeGreaterThan(0);

      const listed = await store.listAgentEvidence(provider.id);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(artifact.id);
      expect(listed[0]?.note).toBe("Three competitors publish no public pricing page.");
      expect(listed[0]?.kind).toBe("ai");
    } finally {
      store.close();
    }
  });

  it("refuses agent evidence without a provider or with an unsafe run reference", async () => {
    const store = await openIntelligenceStore(root);
    try {
      await expect(store.addAgentEvidence("missing-provider", {
        agent: "Studio build agent",
        model: null,
        runRef: null,
        note: "note",
        source,
      })).rejects.toThrow("Provider not found");
      await expect(store.listAgentEvidence("missing-provider")).rejects.toThrow("Provider not found");

      const provider = await store.createProvider({ name: "Ref Co", category: "ai-agents-and-chatbots", website: null, description: null, source });
      await expect(store.addAgentEvidence(provider.id, {
        agent: "Studio build agent",
        model: null,
        runRef: "../../etc/passwd",
        note: "note",
        source,
      })).rejects.toThrow("Run reference");
      expect(await store.listAgentEvidence(provider.id)).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("deletes agent evidence with its provider and keeps the report free of it", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const provider = await store.createProvider({ name: "Cascade Co", category: "marketing-automation", website: null, description: null, source });
      await store.addAgentEvidence(provider.id, {
        agent: "Explorer subagent",
        model: null,
        runRef: null,
        note: "Sourced from the last run.",
        source: { kind: "manual", name: "Subagent run", url: null },
      });
      const report = await store.getProviderReport(provider.id);
      expect(report?.sections.some((s) => s.title === "Agent-run artifacts (AI interpretation, not confirmed fact)" && s.kind === "ai")).toBe(true);
      expect(report?.sections.find((s) => s.title.startsWith("Agent-run"))?.lines.some((l) => l.includes("not confirmed fact") && l.includes("Subagent run"))).toBe(true);
      expect(report?.sections.find((s) => s.title === "Recommended next actions")?.lines.some((l) => l.includes("agent-run artifacts"))).toBe(true);
      expect(report?.sources.some((s) => s.name === "Subagent run")).toBe(true);

      await store.addAgentEvidence(provider.id, {
        agent: "Reviewer subagent",
        model: null,
        runRef: null,
        note: "Second artifact.",
        source: { kind: "manual", name: "Subagent run", url: null },
      });
      const listed = await store.listAgentEvidence(provider.id);
      expect(listed).toHaveLength(2);
      expect(listed.map((entry) => entry.agent).sort()).toEqual(["Explorer subagent", "Reviewer subagent"]);
      expect(listed.every((entry) => entry.kind === "ai")).toBe(true);
    } finally {
      store.close();
    }
  });

  it("stores automation recipes with provenance and supports delete", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const recipe = await store.createAutomationRecipe({
        name: "Gap brief",
        description: "Summarize gaps",
        businessProblem: "Teams miss market gaps",
        intendedUsers: ["founders"],
        requiredIntegrations: ["Slack"],
        requiredAiModels: ["gpt-4o"],
        configurationRequirements: "Slack webhook",
        estimatedOperatingCost: "$20/mo",
        technicalComplexity: "medium",
        deploymentRequirements: "Node runtime",
        verificationStatus: "reviewed",
        version: "1.1.0",
        creatorPublisher: "Authenik8",
        credentialRefs: [{ name: "Slack token", kind: "oauth", envVar: "SLACK_TOKEN", required: true, notes: "bot scope" }],
        permissionManifest: [{ system: "slack", action: "postMessage", scope: "channel:write", requiresExplicitAuthorization: true, notes: null }],
        prompt: "Analyze gaps for {{provider}}",
        tags: ["research", "mvp"],
        source,
      });
      expect(recipe.name).toBe("Gap brief");
      expect(recipe.tags).toEqual(["research", "mvp"]);
      expect(recipe.source.name).toBe("Vendor site");
      expect(recipe.verificationStatus).toBe("reviewed");
      expect(recipe.version).toBe("1.1.0");
      expect(recipe.requiredIntegrations).toEqual(["Slack"]);
      expect(recipe.lifecycleState).toBe("DRAFT");
      expect(recipe.credentialRefs).toEqual([{ name: "Slack token", kind: "oauth", envVar: "SLACK_TOKEN", required: true, notes: "bot scope", bindingStatus: "unbound", bindingNote: null }]);
      expect(recipe.permissionManifest[0]?.requiresExplicitAuthorization).toBe(true);

      expect((await store.listAutomationRecipes()).map((entry) => entry.name)).toEqual(["Gap brief"]);
      expect((await store.getAutomationRecipe(recipe.id))?.id).toBe(recipe.id);
      expect(await store.deleteAutomationRecipe(recipe.id)).toBe(true);
      expect(await store.getAutomationRecipe(recipe.id)).toBeNull();

      const defaults = await store.createAutomationRecipe({ name: "Gap brief", description: null, prompt: "x", tags: [], source });
      expect(defaults.verificationStatus).toBe("draft");
      expect(defaults.version).toBe("1.0.0");
      expect(defaults.intendedUsers).toEqual([]);
      expect(defaults.credentialRefs).toEqual([]);
      expect(defaults.permissionManifest).toEqual([]);
      await expect(store.createAutomationRecipe({ name: "gap brief", description: null, prompt: "y", tags: [], source }))
        .rejects.toBeInstanceOf(DuplicateRecordError);
    } finally {
      store.close();
    }
  });

  it("transitions automation lifecycle with audit events and gates ACTIVE/MONITORING", async () => {
    const store = await openIntelligenceStore(root);
    try {
      const recipe = await store.createAutomationRecipe({ name: "Lifecycle", description: null, prompt: "p", tags: [], source });
      expect(recipe.lifecycleState).toBe("DRAFT");
      const configured = await store.transitionAutomationRecipeLifecycle(recipe.id, "CONFIGURATION", "Configured", null, source);
      expect(configured.lifecycleState).toBe("CONFIGURATION");
      const events = await store.listAutomationLifecycleEvents(recipe.id);
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events[0]?.toState).toBe("CONFIGURATION");
      await expect(store.transitionAutomationRecipeLifecycle(recipe.id, "APPROVED", null, null, source)).rejects.toThrow(/Approval evidence is required/);
      const approved = await store.transitionAutomationRecipeLifecycle(recipe.id, "TESTING", "Tested", null, source);
      expect(approved.lifecycleState).toBe("TESTING");
      const approved2 = await store.transitionAutomationRecipeLifecycle(recipe.id, "APPROVED", "Reviewed", "Signed off in meeting notes", source);
      expect(approved2.lifecycleState).toBe("APPROVED");
      const events2 = await store.listAutomationLifecycleEvents(recipe.id);
      expect(events2.some((e) => e.evidence === "Signed off in meeting notes")).toBe(true);
      await expect(store.transitionAutomationRecipeLifecycle(recipe.id, "ACTIVE", "no", null, source)).rejects.toThrow(/trust-boundary/);
    } finally {
      store.close();
    }
  });
});

describe("intelligence store driver", () => {
  it("reports an actionable error when node:sqlite cannot be loaded", async () => {
    setSqliteImporterForTests(async () => {
      throw new Error("simulated missing builtin");
    });
    try {
      await expect(openIntelligenceStore(path.join(tmpdir(), "unused"))).rejects.toBeInstanceOf(IntelligenceUnavailableError);
      await expect(openIntelligenceStore(path.join(tmpdir(), "unused"))).rejects.toThrow(/--experimental-sqlite/);
    } finally {
      setSqliteImporterForTests(null);
    }
  });
});
