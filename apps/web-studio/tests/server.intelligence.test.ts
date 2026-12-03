import { stat } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { setSqliteImporterForTests } from "../src/intelligence/store.js";
import { DEFAULT_MARKET_CATEGORIES } from "../src/intelligence/types.js";
import { base, sandbox } from "./support/studio-harness.js";

const source = { kind: "manual", name: "Vendor site", url: "https://example.com/pricing" };

function post(route: string, body: unknown, origin = base): Promise<Response> {
  return fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
}

describe("market intelligence routes", () => {
  it("serves the category list the UI is built from", async () => {
    const res = await fetch(`${base}/api/intelligence/categories`);
    expect(res.status).toBe(200);
    const categories = (await res.json()).categories;
    expect(categories.map((entry: { slug: string }) => entry.slug)).toEqual([...DEFAULT_MARKET_CATEGORIES]);
  });

  it("rejects a capture that cannot say where it came from", async () => {
    const res = await post("/api/intelligence/providers", {
      name: "Sourceless",
      category: "crm-and-sales-automation",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("source");
  });

  it("captures, discovers, and inspects a provider with its provenance", async () => {
    const created = await post("/api/intelligence/providers", {
      name: "Stripe",
      category: "crm-and-sales-automation",
      website: "https://stripe.com",
      description: "Card payments API",
      source,
    });
    expect(created.status).toBe(201);
    const provider = (await created.json()).provider;
    expect(provider.name).toBe("Stripe");
    expect(provider.source).toEqual({
      id: expect.any(String),
      kind: "manual",
      name: "Vendor site",
      url: "https://example.com/pricing",
      retrievedAt: expect.any(String),
    });
    expect(provider.observations.length).toBeGreaterThanOrEqual(3);

    const list = await (await fetch(`${base}/api/intelligence/providers`)).json();
    expect(list.providers.map((entry: { name: string }) => entry.name)).toContain("Stripe");

    const filtered = await (await fetch(`${base}/api/intelligence/providers?category=crm-and-sales-automation`)).json();
    expect(filtered.providers.map((entry: { name: string }) => entry.name)).toEqual(["Stripe"]);
    expect((await (await fetch(`${base}/api/intelligence/providers?category=custom-ai-applications`)).json()).providers).toEqual([]);

    const detail = await (await fetch(`${base}/api/intelligence/providers/${provider.id}`)).json();
    expect(detail.provider.id).toBe(provider.id);
    expect(detail.provider.source.name).toBe("Vendor site");
    expect(detail.provider.services).toEqual([]);
    expect(detail.provider.observations[0].source.name).toBe("Vendor site");

    expect((await fetch(`${base}/api/intelligence/providers/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });

  it("records an observation and a service, both with their own source", async () => {
    const created = await post("/api/intelligence/providers", {
      name: "Vercel",
      category: "business-workflow-automation",
      source,
    });
    const provider = (await created.json()).provider;

    const observed = await post(`/api/intelligence/providers/${provider.id}/observations`, {
      field: "website",
      value: "https://vercel.com",
      source: { kind: "feed", name: "Changelog", url: "https://vercel.com/changelog" },
    });
    expect(observed.status).toBe(201);
    expect((await observed.json()).provider.website).toBe("https://vercel.com");

    const observedAgain = await post(`/api/intelligence/providers/${provider.id}/observations`, {
      field: "website",
      value: "https://vercel.com/platform",
      source: { kind: "manual", name: "Sales call", url: null },
    });
    expect(observedAgain.status).toBe(201);
    const afterObservation = (await observedAgain.json()).provider;
    expect(afterObservation.website).toBe("https://vercel.com/platform");
    const history = afterObservation.observations.filter((entry: { field: string }) => entry.field === "website");
    expect(history.map((entry: { value: string }) => entry.value)).toEqual([
      "https://vercel.com/platform",
      "https://vercel.com",
    ]);
    expect(history[0].source.name).toBe("Sales call");
    expect(history[1].source.name).toBe("Changelog");

    const serviced = await post(`/api/intelligence/providers/${provider.id}/services`, {
      name: "Deployments",
      pricingModel: "freemium",
      source,
    });
    expect(serviced.status).toBe(201);
    expect((await serviced.json()).service.providerId).toBe(provider.id);

    const detail = await (await fetch(`${base}/api/intelligence/providers/${provider.id}`)).json();
    expect(detail.provider.serviceCount).toBe(1);
    expect(detail.provider.services[0].name).toBe("Deployments");

    const sources = await (await fetch(`${base}/api/intelligence/sources`)).json();
    expect(sources.sources.map((entry: { name: string }) => entry.name)).toContain("Changelog");
  });

  it("answers 409 for a duplicate capture and 400 for an unknown category", async () => {
    const first = await post("/api/intelligence/providers", {
      name: "Duplicate Probe",
      category: "data-and-research-automation",
      source,
    });
    expect(first.status).toBe(201);

    const second = await post("/api/intelligence/providers", {
      name: "duplicate probe",
      category: "data-and-research-automation",
      source,
    });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain("already captured");

    expect((await fetch(`${base}/api/intelligence/providers?category=nonsense`)).status).toBe(400);
  });

  it("validates ids, URLs, and methods at the boundary", async () => {
    expect((await fetch(`${base}/api/intelligence/providers/not%20an%20id`)).status).toBe(400);

    const unsafeUrl = await post("/api/intelligence/providers", {
      name: "Unsafe URL",
      category: "ai-agents-and-chatbots",
      website: "javascript:alert(1)",
      source,
    });
    expect(unsafeUrl.status).toBe(400);

    expect((await post("/api/intelligence/categories", {})).status).toBe(405);
    expect((await fetch(`${base}/api/intelligence/nope`)).status).toBe(404);
    expect((await fetch(`${base}/api/intelligence`)).status).toBe(404);
  });

  it("keeps cross-origin mutations out of the store", async () => {
    const res = await post(
      "/api/intelligence/providers",
      { name: "Attacker", category: "crm-and-sales-automation", source },
      "http://attacker.example",
    );
    expect(res.status).toBe(403);
    const list = await (await fetch(`${base}/api/intelligence/providers?category=crm-and-sales-automation`)).json();
    expect(list.providers.map((entry: { name: string }) => entry.name)).not.toContain("Attacker");
  });

  it("records an opportunity assessment with validation and source", async () => {
    const created = await post("/api/intelligence/providers", {
      name: "Scored Co",
      category: "ai-agents-and-chatbots",
      source,
    });
    const provider = (await created.json()).provider;

    const badScore = await post(`/api/intelligence/providers/${provider.id}/observations`, {
      field: "opportunityScore",
      value: "101",
      source,
    });
    expect(badScore.status).toBe(400);
    expect((await badScore.json()).error).toContain("Score");

    const badConfidence = await post(`/api/intelligence/providers/${provider.id}/observations`, {
      field: "opportunityConfidence",
      value: "certain",
      source,
    });
    expect(badConfidence.status).toBe(400);

    const scored = await post(`/api/intelligence/providers/${provider.id}/observations`, {
      field: "opportunityScore",
      value: "82",
      source: { kind: "manual", name: "Market note", url: null },
    });
    expect(scored.status).toBe(201);
    const updated = (await scored.json()).provider;
    expect(updated.opportunityScore).toBe(82);
    expect(updated.observations.find((entry: { field: string }) => entry.field === "opportunityScore")?.source.name).toBe("Market note");
  });

  it("keeps the database inside the sandbox .authenik8 directory", async () => {
    await post("/api/intelligence/providers", {
      name: "Locality Probe",
      category: "custom-ai-applications",
      source,
    });
    const file = await stat(path.join(sandbox, ".authenik8", "market-intelligence.db"));
    expect(file.isFile()).toBe(true);
  });

  it("creates, lists, and deletes automation recipes with source attribution", async () => {
    const missingSource = await post("/api/intelligence/automations", { name: "X", prompt: "Do X" });
    expect(missingSource.status).toBe(400);

    const created = await post("/api/intelligence/automations", {
      name: "Competitive brief",
      description: "Research prompt",
      businessProblem: "Teams lack market visibility",
      intendedUsers: ["founders"],
      requiredIntegrations: ["Slack"],
      requiredAiModels: ["gpt-4o"],
      configurationRequirements: "Slack webhook",
      estimatedOperatingCost: "$20/mo",
      technicalComplexity: "medium",
      deploymentRequirements: "Node runtime",
      verificationStatus: "reviewed",
      version: "1.2.0",
      creatorPublisher: "Authenik8",
      credentialRefs: [{ name: "Slack token", kind: "oauth", envVar: "SLACK_TOKEN", required: true, notes: null }],
      permissionManifest: [{ system: "slack", action: "postMessage", scope: "channel:write", requiresExplicitAuthorization: true, notes: null }],
      prompt: "Summarize the provider gaps",
      tags: ["research"],
      source,
    });
    expect(created.status).toBe(201);
    const recipe = (await created.json()).recipe;
    expect(recipe.source.name).toBe("Vendor site");
    expect(recipe.verificationStatus).toBe("reviewed");
    expect(recipe.version).toBe("1.2.0");
    expect(recipe.technicalComplexity).toBe("medium");
    expect(recipe.credentialRefs[0]?.envVar).toBe("SLACK_TOKEN");
    expect(recipe.credentialRefs[0]?.bindingStatus).toBe("unbound");
    expect(recipe.permissionManifest[0]?.requiresExplicitAuthorization).toBe(true);

    const bad = await post("/api/intelligence/automations", {
      name: "Bad refs",
      prompt: "p",
      tags: [],
      source,
      credentialRefs: [{ name: "x", kind: "api", envVar: "X", required: true, notes: null, value: "secret" }],
    });
    expect(bad.status).toBe(400);

    const list = await (await fetch(`${base}/api/intelligence/automations`)).json();
    expect(list.recipes.some((entry: { name: string }) => entry.name === "Competitive brief")).toBe(true);

    const del = await fetch(`${base}/api/intelligence/automations/${recipe.id}`, { method: "DELETE", headers: { origin: base } });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/api/intelligence/automations/${recipe.id}`)).status).toBe(404);
  });

  it("transitions automation lifecycle and gates ACTIVE", async () => {
    const created = await post("/api/intelligence/automations", { name: "Lifecycle API", prompt: "p", tags: [], source });
    const recipe = (await created.json()).recipe;
    expect(recipe.lifecycleState).toBe("DRAFT");
    const transitioned = await post(`/api/intelligence/automations/${recipe.id}/lifecycle`, { toState: "CONFIGURATION", note: "Configured", source });
    expect(transitioned.status).toBe(200);
    expect((await transitioned.json()).recipe.lifecycleState).toBe("CONFIGURATION");
    const events = await (await fetch(`${base}/api/intelligence/automations/${recipe.id}/lifecycle`)).json();
    expect(events.events.length).toBeGreaterThanOrEqual(2);
    const missingEvidence = await post(`/api/intelligence/automations/${recipe.id}/lifecycle`, { toState: "APPROVED", note: "Approved", source });
    expect(missingEvidence.status).toBe(400);
    expect((await missingEvidence.json()).error).toMatch(/Approval evidence is required/);
    const approved = await post(`/api/intelligence/automations/${recipe.id}/lifecycle`, { toState: "APPROVED", note: "Approved", evidence: "Reviewed by ops", source });
    expect(approved.status).toBe(200);
    expect((await approved.json()).recipe.lifecycleState).toBe("APPROVED");
    const gated = await post(`/api/intelligence/automations/${recipe.id}/lifecycle`, { toState: "ACTIVE", note: "no", source });
    expect(gated.status).toBe(400);
    expect((await gated.json()).error).toMatch(/trust-boundary/);
  });

  it("returns a workspace summary aggregate", async () => {
    await post("/api/intelligence/providers", { name: "Sum A", category: "crm-and-sales-automation", source });
    const created = await post("/api/intelligence/providers", { name: "Sum B", category: "data-and-research-automation", source });
    const provider = (await created.json()).provider;
    await post(`/api/intelligence/providers/${provider.id}/observations`, { field: "opportunityScore", value: "88", source });

    const res = await fetch(`${base}/api/intelligence/summary`);
    expect(res.status).toBe(200);
    const summary = (await res.json()).summary;
    expect(summary.providerCount).toBeGreaterThanOrEqual(2);
    expect(summary.scoredCount).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(summary.topOpportunities)).toBe(true);
    expect(summary.topOpportunities.some((entry: { name: string }) => entry.name === "Sum B")).toBe(true);
  });

  it("records an opportunity assessment and exposes snapshots", async () => {
    const created = await post("/api/intelligence/providers", { name: "Assess Route", category: "data-and-research-automation", source });
    const provider = (await created.json()).provider;
    const assessed = await post(`/api/intelligence/providers/${provider.id}/assessment`, {
      classification: "UNDERSERVED",
      summary: "Few providers, clear demand signals",
      kind: "calculated",
      source,
    });
    expect(assessed.status).toBe(201);
    const body = await assessed.json();
    expect(body.provider.opportunityClassification).toBe("UNDERSERVED");
    expect(Array.isArray(body.provider.opportunityFactors)).toBe(true);
    const snapshots = await (await fetch(`${base}/api/intelligence/providers/${provider.id}/snapshots`)).json();
    expect(snapshots.snapshots).toHaveLength(1);
    expect(snapshots.snapshots[0].classification).toBe("UNDERSERVED");
  });

  it("returns an evidence-backed provider report", async () => {
    const created = await post("/api/intelligence/providers", { name: "Report Route", category: "data-and-research-automation", source });
    const provider = (await created.json()).provider;
    const res = await fetch(`${base}/api/intelligence/providers/${provider.id}/report`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.report.providerId).toBe(provider.id);
    expect(body.report.sections.some((s: { kind: string }) => s.kind === "observed")).toBe(true);
    expect(body.report.caveats.length).toBeGreaterThan(0);
  });

  it("captures agent-run artifacts as labeled AI evidence and cites them in the report", async () => {
    const created = await post("/api/intelligence/providers", { name: "Agent Route", category: "data-and-research-automation", source });
    const provider = (await created.json()).provider;
    const route = `${base}/api/intelligence/providers/${provider.id}/agent-evidence`;

    const saved = await post(`/api/intelligence/providers/${provider.id}/agent-evidence`, {
      agent: "Studio build agent",
      model: "gpt-5",
      runRef: "ses-01J",
      note: "No competitor publishes service-level pricing.",
      kind: "observed",
      source: { kind: "manual", name: "Studio agent run", url: null },
    });
    expect(saved.status).toBe(201);
    const evidence = (await saved.json()).evidence;
    expect(evidence.providerId).toBe(provider.id);
    // The kind is structural: a client cannot relabel agent output as observed.
    expect(evidence.kind).toBe("ai");
    expect(evidence.source.name).toBe("Studio agent run");
    expect(evidence.runRef).toBe("ses-01J");

    const list = await (await fetch(route)).json();
    expect(list.evidence).toHaveLength(1);
    expect(list.evidence[0].note).toBe("No competitor publishes service-level pricing.");

    const report = await (await fetch(`${base}/api/intelligence/providers/${provider.id}/report`)).json();
    const section = report.report.sections.find((s: { title: string }) => s.title.startsWith("Agent-run artifacts"));
    expect(section.kind).toBe("ai");
    expect(section.lines[0]).toContain("not confirmed fact");
    expect(section.lines[0]).toContain("Studio agent run");
    expect(report.report.sources.some((s: { name: string }) => s.name === "Studio agent run")).toBe(true);
  });

  it("refuses agent evidence without provenance, with a bad run reference, or without a provider", async () => {
    const created = await post("/api/intelligence/providers", { name: "Agent Validation Co", category: "ai-agents-and-chatbots", source });
    const provider = (await created.json()).provider;

    const noSource = await post(`/api/intelligence/providers/${provider.id}/agent-evidence`, { agent: "Studio build agent", note: "text" });
    expect(noSource.status).toBe(400);
    expect((await noSource.json()).error).toContain("source");

    const emptyNote = await post(`/api/intelligence/providers/${provider.id}/agent-evidence`, { agent: "Studio build agent", note: "   ", source });
    expect(emptyNote.status).toBe(400);

    const badRunRef = await post(`/api/intelligence/providers/${provider.id}/agent-evidence`, {
      agent: "Studio build agent",
      runRef: "../../etc/passwd",
      note: "text",
      source,
    });
    expect(badRunRef.status).toBe(400);
    expect((await badRunRef.json()).error).toContain("Run reference");

    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await post(`/api/intelligence/providers/${missing}/agent-evidence`, { agent: "a", note: "text", source })).status).toBe(404);
    expect((await fetch(`${base}/api/intelligence/providers/${missing}/agent-evidence`)).status).toBe(404);
  });

  it("exports a handoff package without remote execution or secret values", async () => {
    const created = await post("/api/intelligence/providers", {
      name: "Handoff Co",
      category: "business-workflow-automation",
      description: "Tooling gap",
      source,
    });
    const provider = (await created.json()).provider;
    const res = await fetch(`${base}/api/intelligence/providers/${provider.id}/handoff`);
    expect(res.status).toBe(200);
    const handoff = (await res.json()).handoff;
    expect(handoff.remoteExecution).toBe(false);
    expect(handoff.kind).toBe("authenik8-execution-handoff");
    expect(handoff.provider.name).toBe("Handoff Co");
    expect(handoff.envChecklist.some((entry: { secret: boolean }) => entry.secret === true)).toBe(true);
    expect(JSON.stringify(handoff)).not.toContain("sk-");
    expect(handoff.warnings.join(" ")).toContain("did not execute");
  });

  it("answers 503 with guidance when the SQLite driver is unavailable", async () => {
    setSqliteImporterForTests(async () => {
      throw new Error("simulated missing builtin");
    });
    try {
      const res = await post("/api/intelligence/providers", {
        name: "Unavailable Probe",
        category: "crm-and-sales-automation",
        source,
      });
      expect(res.status).toBe(503);
      expect((await res.json()).error).toContain("--experimental-sqlite");
      // Reads degrade the same way instead of hanging or 500ing.
      expect((await fetch(`${base}/api/intelligence/providers`)).status).toBe(503);
    } finally {
      setSqliteImporterForTests(null);
    }
  });
});
