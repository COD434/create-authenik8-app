// @vitest-environment jsdom

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MARKET_CATEGORIES } from "../src/intelligence/types.js";

// Loads the real Studio page and classic scripts so the Market intelligence
// dialog is tested as wired: open/close focus, list and detail rendering with
// provenance, capture validation, and Escape dismissal.

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const SCRIPTS = ["app-state.js", "app-ui.js", "app-markdown.js", "app-template.js", "app-agent.js", "app-intelligence.js", "app-intelligence-prompts.js", "app-intelligence-agent-evidence.js", "app-intelligence-agent-run.js", "app-intelligence-summary.js", "app-intelligence-automations.js"];

type FetchResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  body?: { getReader: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }> } };
};
type FetchInit = { method?: string; body?: string; headers?: Record<string, string> } | undefined;

let context: vm.Context;
let fetchImpl: (url: string, init?: FetchInit) => Promise<FetchResponse>;
let requests: Array<{ url: string; init: FetchInit }> = [];
let postedAgentEvidence: Array<Record<string, unknown>> = [];
// SSE payloads the mocked /api/agent stream yields, split in two on the wire.
let agentSsePayloads: string[] = [];

function sse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function agentStreamResponse(): FetchResponse {
  const bytes = new TextEncoder().encode(agentSsePayloads.join(""));
  const half = Math.floor(bytes.length / 2);
  const chunks = [bytes.slice(0, half), bytes.slice(half)];
  let index = 0;
  return {
    ok: true,
    status: 200,
    json: async () => ({}),
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) return { done: true };
          const value = chunks[index];
          index += 1;
          return { done: false, value };
        },
      }),
    },
  };
}

function scriptFn(name: string): (...args: unknown[]) => unknown {
  const value = Reflect.get(context, name);
  if (typeof value !== "function") throw new Error(`scripts did not define ${name}`);
  return value as (...args: unknown[]) => unknown;
}

function jsonResponse(status: number, body: unknown): FetchResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const source = {
  id: "src-1",
  kind: "manual",
  name: "Vendor site",
  url: "https://stripe.com/pricing",
  retrievedAt: "2026-01-01T00:00:00.000Z",
};

const providerSummary = {
  id: "p-1",
  name: "Stripe",
  category: "crm-and-sales-automation",
  website: "https://stripe.com",
  description: "Card payments API",
  opportunityScore: 82,
  opportunityRationale: "Clear API gap",
  opportunityConfidence: "high",
  opportunityStatus: "pursuing",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  lastObservedAt: "2026-01-02T00:00:00.000Z",
  serviceCount: 1,
  source,
};

const providerDetail = {
  ...providerSummary,
  services: [
    {
      id: "s-1",
      providerId: "p-1",
      name: "Payments API",
      description: "Charge and refund cards",
      pricingModel: "usage-based",
      priceNote: "2.9% + 30c",
      url: "https://stripe.com/payments",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      source,
    },
  ],
  observations: [
    {
      id: "o-2",
      subjectType: "provider",
      subjectId: "p-1",
      field: "website",
      value: "https://stripe.com",
      observedAt: "2026-01-02T00:00:00.000Z",
      source: { ...source, id: "src-2", name: "Changelog", url: null },
    },
    {
      id: "o-1",
      subjectType: "provider",
      subjectId: "p-1",
      field: "category",
      value: "crm-and-sales-automation",
      observedAt: "2026-01-01T00:00:00.000Z",
      source,
    },
  ],
};

const recipe = {
  id: "r-1",
  name: "Competitive brief",
  description: "Summarise a competitor weekly",
  businessProblem: "Manual competitor monitoring",
  intendedUsers: ["Founder"],
  requiredIntegrations: ["Slack"],
  requiredAiModels: [],
  configurationRequirements: null,
  estimatedOperatingCost: "$5/mo",
  technicalComplexity: "low",
  deploymentRequirements: null,
  verificationStatus: "reviewed",
  version: "1.1.0",
  creatorPublisher: "Ops",
  lifecycleState: "DRAFT",
  credentialRefs: [
    { name: "Slack token", kind: "oauth", envVar: "SLACK_TOKEN", required: true, notes: null, bindingStatus: "unbound", bindingNote: null },
  ],
  permissionManifest: [
    { system: "slack", action: "postMessage", scope: "channel", requiresExplicitAuthorization: true, notes: null },
  ],
  prompt: "Post a weekly brief",
  tags: ["research"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  source,
};

const agentArtifact = {
  id: "ae-1",
  providerId: "p-1",
  agent: "Studio build agent",
  model: "gpt-5",
  runRef: "ses-01J",
  note: "No competitor publishes service-level pricing.",
  kind: "ai",
  source: { ...source, id: "src-9", name: "Studio agent run", url: null },
  createdAt: "2026-01-04T00:00:00.000Z",
};

beforeAll(async () => {
  const html = await readFile(path.join(publicDir, "index.html"), "utf8");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.body.replaceChildren(...Array.from(parsed.body.childNodes));

  const jsdomWindow = document.defaultView;
  if (jsdomWindow === null) throw new Error("jsdom window unavailable");
  if (typeof jsdomWindow.matchMedia !== "function") {
    Object.defineProperty(jsdomWindow, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } }),
    });
  }
  Object.defineProperty(jsdomWindow, "requestAnimationFrame", { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) });
  Object.defineProperty(jsdomWindow, "cancelAnimationFrame", { configurable: true, value: (id: number) => clearTimeout(id) });

  fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (init?.method === "POST" && url === "/api/intelligence/providers") {
      return jsonResponse(201, { provider: providerSummary });
    }
    if (url === "/api/intelligence/categories") return jsonResponse(200, { categories: DEFAULT_MARKET_CATEGORIES.map((slug) => ({ slug, name: slug, description: null, sortOrder: 0 })) });
    if (url === "/api/intelligence/summary") {
      return jsonResponse(200, {
        summary: {
          providerCount: 1,
          serviceCount: 1,
          scoredCount: 1,
          averageScore: 82,
          byCategory: [{ category: "crm-and-sales-automation", count: 1 }],
          byStatus: [{ status: "pursuing", count: 1 }],
          topOpportunities: [providerSummary],
          recentObservations: providerDetail.observations,
        },
      });
    }
    if (url === "/api/intelligence/automations") {
      if (init?.method === "POST") return jsonResponse(201, { recipe: { id: "r-1", name: "Test", description: null, prompt: "Do thing", tags: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", source } });
      return jsonResponse(200, { recipes: [] });
    }
    if (url.endsWith("/api/intelligence/automations/r-1/lifecycle")) {
      return jsonResponse(200, {
        events: [
          { fromState: "TESTING", toState: "APPROVED", evidence: "Reviewed against checklist", note: null, createdAt: "2026-01-03T00:00:00.000Z", source },
          { fromState: null, toState: "DRAFT", evidence: null, note: "created", createdAt: "2026-01-01T00:00:00.000Z", source },
        ],
      });
    }
    if (url.endsWith("/agent-evidence")) {
      if (init?.method === "POST") {
        const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        postedAgentEvidence.push(sent);
        const sentSource = (sent.source ?? {}) as { name?: string; url?: string | null };
        return jsonResponse(201, {
          evidence: {
            ...agentArtifact,
            ...sent,
            kind: "ai",
            source: { ...source, id: "src-9", name: sentSource.name ?? "Studio agent run", url: sentSource.url ?? null },
            createdAt: "2026-01-05T00:00:00.000Z",
          },
        });
      }
      return jsonResponse(200, { evidence: [agentArtifact] });
    }
    if (init?.method === "POST" && url === "/api/agent") return agentStreamResponse();
    if (url.startsWith("/api/intelligence/providers?") || url === "/api/intelligence/providers") {
      return jsonResponse(200, { providers: [providerSummary] });
    }
    if (url === "/api/intelligence/providers/p-1") return jsonResponse(200, { provider: providerDetail });
    if (url.endsWith("/observations")) return jsonResponse(201, { provider: providerDetail });
    return jsonResponse(404, { error: "Not found" });
  };

  context = vm.createContext({
    document,
    window: jsdomWindow,
    console,
    localStorage: jsdomWindow.localStorage,
    requestAnimationFrame: jsdomWindow.requestAnimationFrame.bind(jsdomWindow),
    cancelAnimationFrame: jsdomWindow.cancelAnimationFrame.bind(jsdomWindow),
    closeComposerOptions: () => {},
    fetch: (url: string, init?: FetchInit) => fetchImpl(url, init),
    HTMLElement: jsdomWindow.HTMLElement,
    Element: jsdomWindow.Element,
    Node: jsdomWindow.Node,
    Event: jsdomWindow.Event,
    CustomEvent: jsdomWindow.CustomEvent,
    KeyboardEvent: jsdomWindow.KeyboardEvent,
    TextDecoder,
    TextEncoder,
  });
  for (const file of SCRIPTS) {
    const sourceText = await readFile(path.join(publicDir, file), "utf8");
    vm.runInContext(sourceText, context, { filename: file });
  }
});

beforeEach(() => {
  requests = [];
  postedAgentEvidence = [];
  agentSsePayloads = [];
  scriptFn("rememberAgentRunOutput")(null, "");
  (document.getElementById("key") as HTMLInputElement).value = "";
  (document.getElementById("agent-output") as HTMLElement).textContent = "";
  (document.getElementById("intelligence-overlay") as HTMLElement).hidden = true;
  (document.getElementById("intelligence-capture") as HTMLElement).hidden = true;
  (document.getElementById("intelligence-capture-toggle") as HTMLButtonElement).setAttribute("aria-expanded", "false");
  (document.getElementById("intelligence-observation") as HTMLElement).hidden = true;
  const status = document.getElementById("intelligence-status") as HTMLElement;
  status.hidden = true;
  status.textContent = "";
  (document.getElementById("intelligence-search") as HTMLInputElement).value = "";
  (document.getElementById("intelligence-category") as HTMLSelectElement).value = "";
  (document.getElementById("prompt") as HTMLTextAreaElement).value = "";
  document.getElementById("intelligence-list")!.textContent = "";
  document.getElementById("intelligence-detail")!.textContent = "";
});

describe("Market intelligence dialog", () => {
  it("opens with focus on close, loads the list, and restores focus on close", async () => {
    const opener = document.getElementById("intelligence-btn") as HTMLButtonElement;
    opener.focus();
    scriptFn("openIntelligence")(opener);
    const overlay = document.getElementById("intelligence-overlay") as HTMLElement;
    expect(overlay.hidden).toBe(false);
    expect(document.activeElement?.id).toBe("intelligence-close");

    await scriptFn("refreshIntelligence")();
    const items = [...document.querySelectorAll("#intelligence-list .intelligence-item")];
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("Stripe");
    expect(items[0]?.textContent).toContain("sourced: Vendor site");

    scriptFn("closeIntelligence")();
    expect(overlay.hidden).toBe(true);
    expect(document.activeElement?.id).toBe("intelligence-btn");
  });

  it("shows an empty state before any record is captured", () => {
    scriptFn("renderIntelligenceProviders")([]);
    const list = document.getElementById("intelligence-list") as HTMLElement;
    expect(list.textContent).toContain("No records yet");
    scriptFn("renderIntelligenceDetail")(null);
    const detail = document.getElementById("intelligence-detail") as HTMLElement;
    expect(detail.textContent).toContain("Select a provider");
    expect((document.getElementById("intelligence-observation") as HTMLElement).hidden).toBe(true);
  });

  it("renders an automation recipe card with provenance, readiness, and actions", () => {
    scriptFn("renderIntelligenceRecipes")([recipe]);
    const cards = [...document.querySelectorAll("#intelligence-recipes .intelligence-recipe")];
    expect(cards).toHaveLength(1);
    const card = cards[0] as HTMLElement;
    expect(card.textContent).toContain("Competitive brief");
    expect(card.textContent).toContain("reviewed · v1.1.0 · DRAFT");
    expect(card.textContent).toContain("Summarise a competitor weekly");
    expect(card.textContent).toContain("Integrations: Slack");
    expect(card.textContent).toContain("Credential refs (design-time, no secrets): Slack token (SLACK_TOKEN) * [unbound]");
    expect(card.textContent).toContain("slack:postMessage [auth]");
    expect(card.textContent).toContain("Tags: research");
    expect(card.textContent).toContain("Source: Vendor site");
    expect(card.textContent).toContain("Secrets included: no (refs/names only)");
    expect(card.textContent).toContain("Remote execution enabled: no");
    const labels = [...card.querySelectorAll(".intelligence-recipe-actions button")].map((button) => button.textContent);
    expect(labels).toEqual(["Set state", "Use automation", "Customise", "Audit log", "Export audit", "Delete"]);
    expect(card.querySelectorAll("select").length).toBe(1);

    scriptFn("renderIntelligenceRecipes")([]);
    expect(document.getElementById("intelligence-recipes")!.textContent).toContain("No automation recipes yet");
  });

  it("shows design-time deployment readiness in the recipe audit view", async () => {
    scriptFn("renderIntelligenceRecipes")([recipe]);
    const auditBtn = [...document.querySelectorAll("#intelligence-recipes .intelligence-recipe-actions button")]
      .find((button) => button.textContent === "Audit log") as HTMLButtonElement;
    auditBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const log = document.querySelector("#intelligence-recipes .intelligence-recipe-actions + .intelligence-audit-log") as HTMLElement;
    expect(log).toBeTruthy();
    expect(log.textContent).toContain("TESTING -> APPROVED [evidence: Reviewed against checklist] - source: Vendor site");
    expect(log.textContent).toContain("Deployment readiness (design-time):");
    expect(log.textContent).toContain("Lifecycle: DRAFT (ACTIVE/MONITORING gated)");
    expect(log.textContent).toContain("Approval evidence: Reviewed against checklist (2026-01-03T00:00:00.000Z)");
    expect(log.textContent).toContain("Required env vars (names only): SLACK_TOKEN");
    expect(log.textContent).toContain("Unbound required refs: Slack token");
    expect(log.textContent).toContain("Explicit-authorization permissions: slack:postMessage");
    expect(log.textContent).toContain("Secrets included: no (names only)");
    expect(log.textContent).toContain("Remote execution enabled: no (trust-boundary approval required)");
    expect(auditBtn.textContent).toBe("Hide audit");
  });

  it("renders a record with its source, services, and observation history", async () => {
    await scriptFn("selectIntelligenceProvider")("p-1");
    const detail = document.getElementById("intelligence-detail") as HTMLElement;
    expect(detail.textContent).toContain("Stripe");
    expect(detail.textContent).toContain("Card payments API");
    expect(detail.textContent).toContain("Captured by hand");
    expect(detail.textContent).toContain("Vendor site");
    expect(detail.textContent).toContain("Payments API");
    expect(detail.textContent).toContain("2.9% + 30c");
    expect(detail.textContent).toContain("website: https://stripe.com");
    expect(detail.textContent).toContain("Changelog");
    expect(detail.textContent).toContain("82 / 100");
    expect(detail.textContent).toContain("Pursuing");
    expect((document.getElementById("intelligence-observation") as HTMLElement).hidden).toBe(false);

    const link = detail.querySelector("a") as HTMLAnchorElement | null;
    expect(link?.href).toContain("https://stripe.com");
    expect(link?.rel).toContain("noopener");
  });

  it("shows origin and source URL on every service and history row", async () => {
    await scriptFn("selectIntelligenceProvider")("p-1");
    const detail = document.getElementById("intelligence-detail") as HTMLElement;

    const serviceLine = [...detail.querySelectorAll(".intelligence-services .intelligence-source-line")]
      .find((line) => line.textContent?.includes("Payments API") || line.textContent?.includes("Source:")) as HTMLElement;
    expect(serviceLine.textContent).toContain("Source: Vendor site (Captured by hand)");
    const serviceLink = serviceLine.querySelector("a") as HTMLAnchorElement | null;
    expect(serviceLink?.href).toContain("https://stripe.com/pricing");
    expect(serviceLink?.rel).toContain("noreferrer");

    // The website observation came from the Changelog source, which has no
    // URL; it still names its origin rather than inventing a link.
    const historyItems = [...detail.querySelectorAll(".intelligence-history li")];
    expect(historyItems).toHaveLength(2);
    const changelogRow = historyItems.find((row) => row.textContent?.includes("website:")) as HTMLElement;
    expect(changelogRow.textContent).toContain("Changelog (Captured by hand)");
    expect(changelogRow.querySelector("a")).toBeNull();
    const categoryRow = historyItems.find((row) => row.textContent?.includes("category:")) as HTMLElement;
    expect(categoryRow.textContent).toContain("Vendor site (Captured by hand)");
    expect((categoryRow.querySelector("a") as HTMLAnchorElement).href).toContain("https://stripe.com/pricing");
  });

  it("refuses a capture with no source before any request is sent", async () => {
    scriptFn("openIntelligence")(document.getElementById("intelligence-btn"));
    await scriptFn("refreshIntelligence")();
    (document.getElementById("intelligence-capture-toggle") as HTMLButtonElement).click();
    const capture = document.getElementById("intelligence-capture") as HTMLElement;
    expect(capture.hidden).toBe(false);

    const form = document.getElementById("intelligence-capture") as HTMLFormElement;
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    const status = document.getElementById("intelligence-status") as HTMLElement;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain("source");
    expect(requests.filter((entry) => entry.init?.method === "POST")).toHaveLength(0);
  });

  it("captures a provider with a manual source and selects the new record", async () => {
    scriptFn("openIntelligence")(document.getElementById("intelligence-btn"));
    await scriptFn("refreshIntelligence")();
    (document.getElementById("intelligence-capture-toggle") as HTMLButtonElement).click();
    (document.getElementById("intelligence-name") as HTMLInputElement).value = "Stripe";
    (document.getElementById("intelligence-provider-category") as HTMLSelectElement).value = "crm-and-sales-automation";
    (document.getElementById("intelligence-source-name") as HTMLInputElement).value = "Pricing page";

    const form = document.getElementById("intelligence-capture") as HTMLFormElement;
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      const status = document.getElementById("intelligence-status") as HTMLElement;
      expect(status.textContent).toContain("Captured Stripe");
    });

    const post = requests.find((entry) => entry.init?.method === "POST");
    expect(post?.url).toBe("/api/intelligence/providers");
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      name: "Stripe",
      category: "crm-and-sales-automation",
      website: null,
      description: null,
      source: { kind: "manual", name: "Pricing page", url: null },
    });
    expect((document.getElementById("intelligence-capture") as HTMLElement).hidden).toBe(true);
    expect((document.getElementById("intelligence-overlay") as HTMLElement).hidden).toBe(false);
  });

  it("closes on Escape without touching the other dialogs", () => {
    scriptFn("openIntelligence")(document.getElementById("intelligence-btn"));
    const overlay = document.getElementById("intelligence-overlay") as HTMLElement;
    expect(overlay.hidden).toBe(false);

    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay.hidden).toBe(true);
    expect((document.getElementById("agent-overlay") as HTMLElement).hidden).toBe(true);
    expect((document.getElementById("ship-overlay") as HTMLElement).hidden).toBe(true);
  });

  it("prefills Studio composer from a provider record", async () => {
    await scriptFn("selectIntelligenceProvider")("p-1");
    const button = document.querySelector(".intelligence-build-btn") as HTMLButtonElement | null;
    expect(button?.textContent).toContain("Build in Studio");
    button?.click();
    expect((document.getElementById("intelligence-overlay") as HTMLElement).hidden).toBe(true);
    const prompt = (document.getElementById("prompt") as HTMLTextAreaElement).value;
    expect(prompt).toContain("Stripe");
    expect(prompt).toContain("Vendor site");
    expect(prompt).toContain("82/100");
  });

  it("builds evidence-labeled prompts without fabricating demand", () => {
    const detail = { ...providerDetail, opportunityClassification: "UNDERSERVED", opportunityFactors: [
      { key: "orders", label: "Provider total completed orders", value: 420, kind: "observed", evidence: "Seller-wide total; not service-specific demand." },
      { key: "gap", label: "Underserved niche", value: "high", kind: "ai", evidence: "Interpretation from captured factors." },
      { key: "rumour", label: "Rumoured demand surge", value: null, kind: "unverified" },
    ] };

    const build = String(scriptFn("buildStudioPromptFromProvider")(detail));
    expect(build).toContain("Research-backed build brief: Stripe");
    expect(build).toContain("Source: Vendor site");
    expect(build).toContain("[observed] Provider total completed orders: 420");
    expect(build).toContain("Captured AI interpretations (cite as not confirmed fact; do not fabricate):");
    expect(build).toContain("[AI] Underserved niche: high");
    expect(build).toContain("distinguish observed, calculated, AI interpretation, and unverified claims");
    expect(build).not.toMatch(/guaranteed demand|proven demand/i);

    const plan = String(scriptFn("buildImplementationPlanPrompt")(detail));
    expect(plan).toContain("Implementation plan brief: Stripe");
    expect(plan).toContain("(evidence-labeled, not a guarantee)");
    expect(plan).toContain("env vars (names only)");
    expect(plan).toContain("no remote execution without approval");

    const agent = String(scriptFn("buildMarketIntelligenceAgentPrompt")(detail));
    expect(agent).toContain("Market Intelligence Agent");
    expect(agent).toContain("clearly labeled as AI interpretation, not fact");
    expect(agent).toContain("do not scrape or fabricate marketplace data");

    const reportText = String(scriptFn("formatIntelligenceReportForPrompt")({
      providerName: "Stripe",
      generatedAt: "2026-01-02T00:00:00.000Z",
      classification: "UNDERSERVED",
      score: 82,
      confidence: "high",
      status: "pursuing",
      summary: "Observed gap in payments tooling.",
      sections: [{ title: "Observed facts", kind: "observed", lines: ["Provider: Stripe"] }],
      caveats: ["Unverified claims are not confirmed demand."],
    }));
    expect(reportText).toContain("Classification: UNDERSERVED");
    expect(reportText).toContain("## Observed facts [observed]");
    expect(reportText).toContain("- Unverified claims are not confirmed demand.");
    expect(reportText).toContain("Do not fabricate marketplace demand.");
  });

  it("carries a stated business problem into build and plan briefs as user input", () => {
    const problem = "Qualify inbound leads and create CRM tasks";
    const withProblem = String(scriptFn("buildStudioPromptFromProvider")(providerDetail, `  ${problem}  `));
    expect(withProblem).toContain("Business problem (stated by you, not market evidence):");
    expect(withProblem).toContain(problem);
    // The problem is user text, so it must not read as a sourced fact.
    expect(withProblem).not.toContain(`Source: ${problem}`);

    const planWithProblem = String(scriptFn("buildImplementationPlanPrompt")(providerDetail, problem));
    expect(planWithProblem).toContain("Business problem (stated by you, not market evidence):");
    expect(planWithProblem).toContain(problem);

    // No problem (or a blank one) changes nothing, so Builder-mode output is stable.
    const blank = String(scriptFn("buildStudioPromptFromProvider")(providerDetail, "   "));
    expect(blank).not.toContain("Business problem (stated by you");
    expect(blank).toContain("Research-backed build brief: Stripe");
  });

  it("offers a Plan action on a recommendation and carries the problem through", async () => {
    scriptFn("openIntelligence")(document.getElementById("intelligence-business-btn"), "business");
    (document.getElementById("intelligence-problem-input") as HTMLTextAreaElement).value =
      "Qualify inbound leads and create CRM tasks";
    await scriptFn("refreshIntelligenceSummary")();

    const card = document.querySelector(".intelligence-recommendation") as HTMLElement | null;
    expect(card).toBeTruthy();
    const buttons = [...card!.querySelectorAll("button")] as HTMLButtonElement[];
    expect(buttons.map((button) => button.textContent)).toEqual(["Inspect", "Plan", "Agent", "Build"]);

    buttons.find((button) => button.textContent === "Agent")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((document.getElementById("intelligence-overlay") as HTMLElement).hidden).toBe(false);
    expect((document.getElementById("intelligence-body") as HTMLElement).dataset.mode).toBe("builder");
    expect(document.querySelector("#intelligence-detail .intelligence-agent-run")).toBeTruthy();
    // close and reopen business mode for the rest of the flow
    scriptFn("openIntelligence")(document.getElementById("intelligence-business-btn"), "business");
    await scriptFn("refreshIntelligenceSummary")();
    const planButtons = [...document.querySelectorAll(".intelligence-recommendation button")] as HTMLButtonElement[];
    planButtons.find((button) => button.textContent === "Plan")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((document.getElementById("intelligence-overlay") as HTMLElement).hidden).toBe(true);
    const planPrompt = (document.getElementById("prompt") as HTMLTextAreaElement).value;
    expect(planPrompt).toContain("Implementation plan brief: Stripe");
    expect(planPrompt).toContain("Business problem (stated by you, not market evidence):");
    expect(planPrompt).toContain("Qualify inbound leads and create CRM tasks");
    expect(planPrompt).toContain("env vars (names only)");

    scriptFn("openIntelligence")(document.getElementById("intelligence-business-btn"), "business");
    await scriptFn("refreshIntelligenceSummary")();
    const rebuilt = [...document.querySelectorAll(".intelligence-recommendation button")] as HTMLButtonElement[];
    rebuilt.find((button) => button.textContent === "Build")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const buildPrompt = (document.getElementById("prompt") as HTMLTextAreaElement).value;
    expect(buildPrompt).toContain("Research-backed build brief: Stripe");
    expect(buildPrompt).toContain("Business problem (stated by you, not market evidence):");
    expect(buildPrompt).toContain("Qualify inbound leads and create CRM tasks");
    expect(buildPrompt).toContain("Source: Vendor site");
    scriptFn("closeIntelligence")();
    scriptFn("setIntelligenceMode")("builder");
  });

  it("shows and captures agent-run artifacts as labeled AI evidence", async () => {
    await scriptFn("selectIntelligenceProvider")("p-1");
    const section = document.querySelector("#intelligence-detail .intelligence-agent-evidence") as HTMLElement;
    expect(section).toBeTruthy();
    expect(section.textContent).toContain("Agent-run artifacts");

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(section.textContent).toContain("Studio build agent / gpt-5");
    expect(section.textContent).toContain("No competitor publishes service-level pricing.");
    expect(section.textContent).toContain("AI interpretation");
    expect(section.textContent).toContain("source: Studio agent run");
    expect(section.textContent).toContain("run: ses-01J");
    expect(section.textContent).toContain("not confirmed fact");

    const note = section.querySelector("textarea") as HTMLTextAreaElement;
    const inputs = [...section.querySelectorAll("input")];
    const agentInput = inputs.find((input) => input.placeholder.startsWith("Agent")) as HTMLInputElement;
    const runRefInput = inputs.find((input) => input.placeholder.startsWith("Run reference")) as HTMLInputElement;
    const sourceInput = inputs.find((input) => input.placeholder.startsWith("Source name")) as HTMLInputElement;
    const buttons = [...section.querySelectorAll("button")];
    const fromRun = buttons.find((button) => button.textContent === "Use last agent output") as HTMLButtonElement;
    const save = buttons.find((button) => button.textContent === "Save as AI evidence") as HTMLButtonElement;

    fromRun.click();
    expect(document.getElementById("intelligence-status")!.textContent).toContain("No agent output yet");

    note.value = "Two of three competitors list no public pricing.";
    agentInput.value = "Explorer subagent";
    runRefInput.value = "";
    sourceInput.value = "Subagent run";
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(postedAgentEvidence).toHaveLength(1);
    expect(postedAgentEvidence[0]).toMatchObject({
      agent: "Explorer subagent",
      note: "Two of three competitors list no public pricing.",
      runRef: null,
      source: { kind: "manual", name: "Subagent run", url: null },
    });
    expect(document.getElementById("intelligence-status")!.textContent).toContain("AI interpretation with source attribution");
    expect(note.value).toBe("");
    expect(section.textContent).toContain("Studio build agent / gpt-5");
  });

  it("runs the Market Intelligence agent from the record and keeps its output citable", async () => {
    (document.getElementById("key") as HTMLInputElement).value = "sk-or-test-key";
    agentSsePayloads = [
      sse({ agent: { phase: "start" } }),
      sse({ agentEvent: { index: 0, data: { type: "text", part: "Observed summary" } } }),
      sse({ agent: { phase: "done", ok: true, durationMs: 2000, outputTail: "\nObserved summary: two of three competitors list no public pricing." } }),
    ];
    await scriptFn("selectIntelligenceProvider")("p-1");

    const section = document.querySelector("#intelligence-detail .intelligence-agent-run") as HTMLElement;
    expect(section).toBeTruthy();
    expect(section.textContent).toContain("Research, classification, and reporting only");
    expect(section.textContent).toContain("AI interpretation, not confirmed fact");
    const brief = section.querySelector("textarea") as HTMLTextAreaElement;
    expect(brief.value).toContain("Market Intelligence Agent");
    expect(brief.value).toContain("Stripe");
    expect(brief.value).toContain("do not scrape or fabricate marketplace data");

    const runBtn = [...section.querySelectorAll("button")].find((button) => button.textContent === "Run agent") as HTMLButtonElement;
    runBtn.click();

    await vi.waitFor(() => expect(requests.some((request) => request.url === "/api/agent")).toBe(true));
    const request = requests.find((candidate) => candidate.url === "/api/agent")!;
    expect(request.init?.headers?.["X-OpenRouter-Key"]).toBe("sk-or-test-key");
    const sent = JSON.parse(String(request.init?.body)) as Record<string, unknown>;
    expect(sent.profile).toBe("market-intelligence");
    expect(String(sent.prompt)).toContain("Provider: Stripe");

    await vi.waitFor(() => expect(section.querySelector("pre")!.textContent).toContain("two of three competitors"));
    expect(section.querySelector("pre")!.textContent).toContain("Observed summary");
    expect(section.textContent).toContain("Agent finished");
    expect(document.getElementById("intelligence-status")!.textContent).toContain("Market Intelligence agent finished");

    // The output survives a detail re-render, so citing it does not depend on
    // the panel still being mounted.
    await scriptFn("selectIntelligenceProvider")("p-1");
    const rerendered = document.querySelector("#intelligence-detail .intelligence-agent-run pre") as HTMLElement;
    expect(rerendered.textContent).toContain("two of three competitors list no public pricing");

    const evidence = document.querySelector("#intelligence-detail .intelligence-agent-evidence") as HTMLElement;
    const fromRun = [...evidence.querySelectorAll("button")].find((button) => button.textContent === "Use last agent output") as HTMLButtonElement;
    fromRun.click();
    expect((evidence.querySelector("textarea") as HTMLTextAreaElement).value).toContain("two of three competitors list no public pricing");
    expect(document.getElementById("intelligence-status")!.textContent).toContain("Filled from the last agent run");
  });

  it("runs the intelligence agent without an OpenRouter key", async () => {
    await scriptFn("selectIntelligenceProvider")("p-1");
    const section = document.querySelector("#intelligence-detail .intelligence-agent-run") as HTMLElement;
    const runBtn = [...section.querySelectorAll("button")].find((button) => button.textContent === "Run agent") as HTMLButtonElement;
    runBtn.click();
    await vi.waitFor(() => expect(requests.some((request) => request.url === "/api/agent")).toBe(true));

    const request = requests.find((candidate) => candidate.url === "/api/agent")!;
    // No key: the header is omitted so the server falls back to OpenCode's
    // stored credentials, and the OpenRouter catalog model is not sent.
    expect(request.init?.headers?.["X-OpenRouter-Key"]).toBeUndefined();
    const sent = JSON.parse(String(request.init?.body)) as Record<string, unknown>;
    expect(sent.model).toBeUndefined();
    expect(section.textContent).toContain("stored credentials");
  });

  it("keeps a failed run out of the citable output", async () => {
    (document.getElementById("key") as HTMLInputElement).value = "sk-or-test-key";
    agentSsePayloads = [sse({ agent: { phase: "done", ok: false, errorCode: "runtime_missing", durationMs: 10 } })];
    await scriptFn("selectIntelligenceProvider")("p-1");

    const section = document.querySelector("#intelligence-detail .intelligence-agent-run") as HTMLElement;
    const runBtn = [...section.querySelectorAll("button")].find((button) => button.textContent === "Run agent") as HTMLButtonElement;
    runBtn.click();

    await vi.waitFor(() => expect(section.textContent).toContain("no spawnable opencode CLI"));
    expect(document.getElementById("intelligence-status")!.textContent).toContain("Market Intelligence agent failed");

    const evidence = document.querySelector("#intelligence-detail .intelligence-agent-evidence") as HTMLElement;
    const fromRun = [...evidence.querySelectorAll("button")].find((button) => button.textContent === "Use last agent output") as HTMLButtonElement;
    fromRun.click();
    expect(document.getElementById("intelligence-status")!.textContent).toContain("No agent output yet");

    // The build agent's output window stays the fallback when it has text.
    (document.getElementById("agent-output") as HTMLElement).textContent = "build agent output";
    fromRun.click();
    expect((evidence.querySelector("textarea") as HTMLTextAreaElement).value).toBe("build agent output");
  });

  it("switches between Business and Builder workspace modes", () => {
    scriptFn("openIntelligence")(document.getElementById("intelligence-btn"));
    const body = document.getElementById("intelligence-body") as HTMLElement;
    const business = document.getElementById("intelligence-business") as HTMLElement;
    const businessBtn = document.getElementById("intelligence-mode-business") as HTMLButtonElement;
    const builderBtn = document.getElementById("intelligence-mode-builder") as HTMLButtonElement;

    expect(body.dataset.mode).toBe("builder");
    expect(business.hidden).toBe(true);
    expect(builderBtn.getAttribute("aria-checked")).toBe("true");

    businessBtn.click();
    expect(body.dataset.mode).toBe("business");
    expect(business.hidden).toBe(false);
    expect(businessBtn.getAttribute("aria-checked")).toBe("true");

    builderBtn.click();
    expect(body.dataset.mode).toBe("builder");
    expect(business.hidden).toBe(true);
  });

  it("opens straight into Business mode from its sidebar entry point", () => {
    const opener = document.getElementById("intelligence-business-btn") as HTMLButtonElement;
    opener.click();

    const body = document.getElementById("intelligence-body") as HTMLElement;
    const business = document.getElementById("intelligence-business") as HTMLElement;
    const businessBtn = document.getElementById("intelligence-mode-business") as HTMLButtonElement;
    expect(body.dataset.mode).toBe("business");
    expect(business.hidden).toBe(false);
    expect(businessBtn.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement?.id).toBe("intelligence-close");

    scriptFn("closeIntelligence")();
    // The Builder entry point must not inherit the Business selection.
    (document.getElementById("intelligence-btn") as HTMLButtonElement).click();
    expect(body.dataset.mode).toBe("builder");
    expect(business.hidden).toBe(true);
    scriptFn("closeIntelligence")();
    scriptFn("setIntelligenceMode")("builder");
  });
});
