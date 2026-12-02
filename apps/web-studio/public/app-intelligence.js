// Market intelligence: discover captured providers, inspect one with its
// services and observations, and keep every fact tied to its source.
// Rendering is textContent-only; a record's URL becomes an href only when it
// is a real http(s) address, so a stored value can never inject markup.

const intelligenceSearch = document.getElementById("intelligence-search");
const intelligenceCategory = document.getElementById("intelligence-category");
const intelligenceCaptureToggle = document.getElementById("intelligence-capture-toggle");
const intelligenceCapture = document.getElementById("intelligence-capture");
const intelligenceProviderCategory = document.getElementById("intelligence-provider-category");
const intelligenceStatus = document.getElementById("intelligence-status");
const intelligenceList = document.getElementById("intelligence-list");
const intelligenceDetail = document.getElementById("intelligence-detail");
const intelligenceObservation = document.getElementById("intelligence-observation");
const intelligenceObservationField = document.getElementById("intelligence-observation-field");
const intelligenceObservationValue = document.getElementById("intelligence-observation-value");
const intelligenceObservationSource = document.getElementById("intelligence-observation-source");
const intelligenceObservationSourceUrl = document.getElementById("intelligence-observation-source-url");
const intelligenceSummaryBody = document.getElementById("intelligence-summary-body");
const intelligenceSummaryRefresh = document.getElementById("intelligence-summary-refresh");
const intelligenceRecipeToggle = document.getElementById("intelligence-recipe-toggle");
const intelligenceRecipeForm = document.getElementById("intelligence-recipe-form");
const intelligenceRecipes = document.getElementById("intelligence-recipes");
const intelligenceBody = document.getElementById("intelligence-body");
const intelligenceModeBusiness = document.getElementById("intelligence-mode-business");
const intelligenceModeBuilder = document.getElementById("intelligence-mode-builder");
const intelligenceBusiness = document.getElementById("intelligence-business");
const intelligenceProblemInput = document.getElementById("intelligence-problem-input");
const intelligenceProblemResearch = document.getElementById("intelligence-problem-research");
const intelligenceProblemBuild = document.getElementById("intelligence-problem-build");
const intelligenceRecommendations = document.getElementById("intelligence-recommendations");

let intelligenceProviders = [];
let intelligenceSelectedId = null;
let intelligenceCategoryCount = -1;
let intelligenceMode = "builder";

function setIntelligenceMode(mode) {
  intelligenceMode = mode === "business" ? "business" : "builder";
  const business = intelligenceMode === "business";
  if (intelligenceBody) intelligenceBody.dataset.mode = intelligenceMode;
  if (intelligenceBusiness) intelligenceBusiness.hidden = !business;
  if (intelligenceModeBusiness) {
    intelligenceModeBusiness.classList.toggle("is-active", business);
    intelligenceModeBusiness.setAttribute("aria-checked", String(business));
  }
  if (intelligenceModeBuilder) {
    intelligenceModeBuilder.classList.toggle("is-active", !business);
    intelligenceModeBuilder.setAttribute("aria-checked", String(!business));
  }
}

function intelligenceLabel(value) {
  return value
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function intelligenceDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function setIntelligenceStatus(message, tone) {
  intelligenceStatus.textContent = message;
  if (tone) intelligenceStatus.dataset.tone = tone;
  else intelligenceStatus.removeAttribute("data-tone");
  intelligenceStatus.hidden = message === "";
}

async function intelligenceRequest(pathname, options) {
  const response = await fetch(pathname, options);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = body !== null && typeof body.error === "string"
      ? body.error
      : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body;
}

function intelligenceLink(url) {
  if (/^https?:\/\//i.test(url)) {
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noreferrer noopener";
    link.textContent = url;
    return link;
  }
  const plain = document.createElement("span");
  plain.textContent = url;
  return plain;
}

function intelligenceElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function intelligenceRow(container, label, value) {
  container.appendChild(intelligenceElement("dt", "", label));
  const detail = document.createElement("dd");
  if (typeof value === "string") detail.textContent = value;
  else detail.appendChild(value);
  container.appendChild(detail);
}

function markIntelligenceSelection(id) {
  for (const item of intelligenceList.querySelectorAll(".intelligence-item")) {
    const active = item.dataset.id === id;
    item.classList.toggle("is-active", active);
    item.setAttribute("aria-pressed", String(active));
  }
}

function renderIntelligenceProviders(providers) {
  const query = intelligenceSearch.value.trim().toLowerCase();
  const visible = query === ""
    ? providers
    : providers.filter((provider) => `${provider.name} ${provider.description ?? ""}`.toLowerCase().includes(query));

  intelligenceList.textContent = "";
  if (visible.length === 0) {
    const empty = intelligenceElement(
      "p",
      "intelligence-empty",
      providers.length === 0
        ? "No records yet. Capture a provider to get started."
        : "No provider matches that search.",
    );
    intelligenceList.appendChild(empty);
    return;
  }

  for (const provider of visible) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "intelligence-item";
    item.dataset.id = provider.id;
    item.setAttribute("aria-pressed", "false");
    item.appendChild(intelligenceElement("span", "intelligence-item-name", provider.name));
    const score = typeof provider.opportunityScore === "number" ? ` · score ${provider.opportunityScore}` : "";
    const classification = provider.opportunityClassification ? ` · ${provider.opportunityClassification}` : "";
    item.appendChild(
      intelligenceElement(
        "span",
        "intelligence-item-meta",
        `${intelligenceLabel(String(provider.category))}${classification}${score} · sourced: ${provider.source.name}`,
      ),
    );
    item.addEventListener("click", () => {
      void selectIntelligenceProvider(provider.id);
    });
    intelligenceList.appendChild(item);
  }
  markIntelligenceSelection(intelligenceSelectedId);
}

function buildStudioPromptFromProvider(provider) {
  const lines = [
    `Research-backed build brief: ${provider.name}`,
    "",
    `Category: ${intelligenceLabel(String(provider.category))}`,
  ];
  if (provider.website) lines.push(`Website: ${provider.website}`);
  if (provider.description) lines.push(`Description: ${provider.description}`);
  if (provider.opportunityClassification) lines.push(`Opportunity classification: ${provider.opportunityClassification}`);
  if (provider.opportunityScore !== null) lines.push(`Opportunity score: ${provider.opportunityScore}/100`);
  if (provider.opportunityStatus !== null) lines.push(`Opportunity status: ${intelligenceLabel(String(provider.opportunityStatus))}`);
  if (provider.opportunityConfidence !== null) lines.push(`Opportunity confidence: ${intelligenceLabel(String(provider.opportunityConfidence))}`);
  if (provider.opportunityRationale !== null) lines.push(`Opportunity rationale: ${provider.opportunityRationale}`);
  if (provider.opportunityAssessedAt) lines.push(`Opportunity assessed: ${intelligenceDate(provider.opportunityAssessedAt)}`);
  lines.push(`Source: ${provider.source.name}${provider.source.url ? ` (${provider.source.url})` : ""}`);
  if (Array.isArray(provider.opportunityFactors) && provider.opportunityFactors.length > 0) {
    lines.push("", "Evidence factors (labeled):");
    for (const factor of provider.opportunityFactors.slice(0, 8)) {
      const value = factor.value === null ? "n/a" : String(factor.value);
      lines.push(`- [${factor.kind}] ${factor.label}: ${value}${factor.unit ? ` ${factor.unit}` : ""}${factor.evidence ? ` - ${factor.evidence}` : ""}`);
    }
  }
  if (Array.isArray(provider.services) && provider.services.length > 0) {
    lines.push("", "Known services:");
    for (const service of provider.services.slice(0, 6)) {
      lines.push(`- ${service.name} (${intelligenceLabel(String(service.pricingModel))})${service.priceNote ? `: ${service.priceNote}` : ""} - source: ${service.source.name}`);
    }
  }
  lines.push(
    "",
    "I want to build a product opportunity inspired by this gap. Propose a focused MVP, key user flow, and what to validate first.",
    "Constraints: keep claims grounded in sourced facts above; distinguish observed, calculated, AI interpretation, and unverified claims; do not fabricate marketplace demand; identify integrations/credentials before implementation.",
  );
  return lines.join("\n");
}

function buildImplementationPlanPrompt(provider) {
  const lines = [
    `Implementation plan brief: ${provider.name}`,
    "",
    `Category: ${intelligenceLabel(String(provider.category))}`,
  ];
  if (provider.opportunityClassification) lines.push(`Classification: ${provider.opportunityClassification} (evidence-labeled, not a guarantee)`);
  if (provider.opportunityScore !== null) lines.push(`Opportunity score: ${provider.opportunityScore}/100`);
  lines.push(`Source: ${provider.source.name}${provider.source.url ? ` (${provider.source.url})` : ""}`);
  if (Array.isArray(provider.opportunityFactors) && provider.opportunityFactors.length > 0) {
    lines.push("", "Evidence factors:");
    for (const factor of provider.opportunityFactors.slice(0, 8)) {
      lines.push(`- [${factor.kind}] ${factor.label}: ${factor.value ?? "n/a"}${factor.unit ? ` ${factor.unit}` : ""}`);
    }
  }
  lines.push(
    "",
    "Create a staged implementation plan. Include:",
    "1) Problem statement and target user",
    "2) MVP scope and non-goals",
    "3) Required integrations, credentials, and env vars (names only)",
    "4) Authenik8 components/APIs to use",
    "5) Test plan and validation signals",
    "6) Security/permissions and explicit-user-authorization boundaries",
    "7) Deployment/export preparation (no remote execution without approval)",
    "",
    "Label assumptions, AI interpretations, and unverified claims clearly.",
  );
  return lines.join("\n");
}

function buildMarketIntelligenceAgentPrompt(provider) {
  const lines = [
    "Act as the Market Intelligence Agent for Authenik8. Produce an evidence-backed research brief.",
    "",
    `Provider: ${provider.name}`,
    `Category: ${intelligenceLabel(String(provider.category))}`,
  ];
  if (provider.website) lines.push(`Website: ${provider.website}`);
  if (provider.description) lines.push(`Description: ${provider.description}`);
  if (provider.opportunityClassification) lines.push(`Classification: ${provider.opportunityClassification}`);
  if (provider.opportunityScore !== null) lines.push(`Score: ${provider.opportunityScore}/100`);
  if (provider.opportunityConfidence) lines.push(`Confidence: ${provider.opportunityConfidence}`);
  if (provider.opportunityRationale) lines.push(`Rationale: ${provider.opportunityRationale}`);
  lines.push(`Source: ${provider.source.name}${provider.source.url ? ` (${provider.source.url})` : ""}`);
  if (Array.isArray(provider.opportunityFactors) && provider.opportunityFactors.length > 0) {
    lines.push("", "Evidence factors:");
    for (const factor of provider.opportunityFactors.slice(0, 10)) {
      lines.push(`- [${factor.kind}] ${factor.label}: ${factor.value ?? "n/a"}${factor.unit ? ` ${factor.unit}` : ""}`);
    }
  }
  if (Array.isArray(provider.services) && provider.services.length > 0) {
    lines.push("", "Observed services:");
    for (const service of provider.services.slice(0, 8)) {
      lines.push(`- ${service.name} (${service.pricingModel}) - source: ${service.source.name}`);
    }
  }
  lines.push(
    "",
    "Deliverables:",
    "1) Evidence-backed market summary (observed only)",
    "2) Opportunity assessment (calculated/heuristic, explain assumptions)",
    "3) AI interpretation (clearly labeled as AI interpretation, not fact)",
    "4) Unverified hypotheses (clearly labeled unverified; no fabricated demand)",
    "5) Recommended next actions and build/customise/use decision",
    "",
    "Rules: do not scrape or fabricate marketplace data; cite provided sources; distinguish observed/calculated/AI interpretation/unverified; do not take destructive or financial actions.",
  );
  return lines.join("\n");
}

async function exportIntelligenceHandoff(providerId, providerName) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(providerId)}/handoff`);
    const blob = new Blob([JSON.stringify(body.handoff, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = String(providerName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "provider";
    link.href = url;
    link.download = `${safeName}-handoff.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setIntelligenceStatus("Handoff package downloaded. Review it before using an external runner.", "ok");
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function formatIntelligenceReportForPrompt(report) {
  const lines = [
    `Evidence-backed intelligence report: ${report.providerName}`,
    `Generated: ${report.generatedAt}`,
    `Classification: ${report.classification ?? "UNCLASSIFIED"}`,
    `Score: ${report.score ?? "n/a"} | Confidence: ${report.confidence ?? "n/a"} | Status: ${report.status ?? "n/a"}`,
    "",
    report.summary,
    "",
  ];
  for (const section of report.sections ?? []) {
    lines.push(`## ${section.title} [${section.kind}]`);
    for (const line of section.lines ?? []) lines.push(line.startsWith("-") ? line : `- ${line}`);
    lines.push("");
  }
  if (Array.isArray(report.caveats) && report.caveats.length > 0) {
    lines.push("## Caveats");
    for (const caveat of report.caveats) lines.push(`- ${caveat}`);
    lines.push("");
  }
  lines.push("Use this report as evidence-backed context. Distinguish observed, calculated, AI interpretation, and unverified claims. Do not fabricate marketplace demand.");
  return lines.join("\n");
}

function renderIntelligenceReport(report) {
  const existing = intelligenceDetail.querySelector(".intelligence-report");
  if (existing) existing.remove();
  const section = document.createElement("section");
  section.className = "intelligence-report";
  section.appendChild(intelligenceElement("h4", "intelligence-section-title", "Evidence-backed report"));
  section.appendChild(intelligenceElement("p", "intelligence-desc", report.summary));
  section.appendChild(intelligenceElement("p", "intelligence-source-line", `Generated: ${intelligenceDate(report.generatedAt)} · Classification: ${report.classification ?? "UNCLASSIFIED"}`));

  const actions = document.createElement("div");
  actions.className = "intelligence-actions";
  const useBtn = document.createElement("button");
  useBtn.type = "button";
  useBtn.className = "btn-secondary intelligence-mini-btn";
  useBtn.textContent = "Use in Studio";
  useBtn.title = "Prefill composer with this evidence-backed report";
  useBtn.addEventListener("click", () => {
    closeIntelligence();
    promptEl.value = formatIntelligenceReportForPrompt(report);
    promptEl.style.height = "auto";
    promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
    promptEl.focus();
    promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
    if (typeof saveDraft === "function") saveDraft();
  });
  actions.appendChild(useBtn);
  section.appendChild(actions);

  for (const reportSection of report.sections ?? []) {
    const h = intelligenceElement("h5", "intelligence-section-title", `${reportSection.title} `); h.appendChild(intelligenceElement("span", `intelligence-evidence-badge intelligence-evidence-${String(reportSection.kind || "unverified")}`, `[${reportSection.kind}]`)); section.appendChild(h);
    const list = document.createElement("ul");
    list.className = "intelligence-services";
    for (const line of reportSection.lines ?? []) {
      const item = document.createElement("li");
      item.appendChild(intelligenceElement("p", "intelligence-source-line", line));
      list.appendChild(item);
    }
    section.appendChild(list);
  }
  if (Array.isArray(report.caveats) && report.caveats.length > 0) {
    section.appendChild(intelligenceElement("h5", "intelligence-section-title", "Caveats"));
    const caveats = document.createElement("ul");
    caveats.className = "intelligence-services";
    for (const caveat of report.caveats) {
      const item = document.createElement("li");
      item.appendChild(intelligenceElement("p", "intelligence-source-line", caveat));
      caveats.appendChild(item);
    }
    section.appendChild(caveats);
  }
  intelligenceDetail.appendChild(section);
}

async function viewIntelligenceReport(providerId) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(providerId)}/report`);
    renderIntelligenceReport(body.report);
    setIntelligenceStatus("Evidence-backed report loaded.", "ok");
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

async function exportIntelligenceReport(providerId, providerName) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(providerId)}/report`);
    const blob = new Blob([JSON.stringify(body.report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = String(providerName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "provider";
    link.href = url;
    link.download = `${safeName}-report.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setIntelligenceStatus("Evidence-backed report downloaded.", "ok");
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function prefillStudioFromProvider(provider) {
  const prompt = buildStudioPromptFromProvider(provider);
  closeIntelligence();
  promptEl.value = prompt;
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
  promptEl.focus();
  promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
  if (typeof saveDraft === "function") saveDraft();
}

function prefillComposerWithText(text) {
  closeIntelligence();
  promptEl.value = text;
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
  promptEl.focus();
  promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
  if (typeof saveDraft === "function") saveDraft();
}

function renderIntelligenceRecordHead(provider) {
  const head = document.createElement("div");
  head.className = "intelligence-record-head";
  head.appendChild(intelligenceElement("h3", "", provider.name));
  head.appendChild(intelligenceElement("span", "intelligence-chip", intelligenceLabel(String(provider.category))));
  intelligenceDetail.appendChild(head);
  const actions = document.createElement("div");
  actions.className = "intelligence-actions";
  const mkBtn = (text, cls, title, onClick) => {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = cls; btn.textContent = text; btn.title = title;
    btn.addEventListener("click", onClick);
    return btn;
  };
  actions.append(
    mkBtn("Build in Studio", "btn-primary intelligence-build-btn", "Prefill the Studio composer with sourced context from this record", () => prefillStudioFromProvider(provider)),
    mkBtn("Plan in Studio", "btn-secondary intelligence-build-btn", "Prefill a staged implementation plan with evidence labels and security boundaries", () => prefillComposerWithText(buildImplementationPlanPrompt(provider))),
    mkBtn("Agent brief", "btn-secondary intelligence-build-btn", "Prefill a Market Intelligence Agent brief (AI interpretation must be labeled)", () => prefillComposerWithText(buildMarketIntelligenceAgentPrompt(provider))),
    mkBtn("Export handoff", "btn-secondary intelligence-build-btn", "Download a reviewed handoff package for an external runner (no remote execution, no secrets)", () => { void exportIntelligenceHandoff(provider.id, provider.name); }),
    mkBtn("View report", "btn-secondary intelligence-build-btn", "Show an evidence-backed report inline", () => { void viewIntelligenceReport(provider.id); }),
    mkBtn("Export report", "btn-secondary intelligence-build-btn", "Download an evidence-backed report (observed/calculated/AI/unverified labels)", () => { void exportIntelligenceReport(provider.id, provider.name); }),
  );
  intelligenceDetail.appendChild(actions);
  if (provider.description) intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-desc", provider.description));
  if (provider.website) {
    const website = document.createElement("p");
    website.className = "intelligence-website";
    website.appendChild(intelligenceLink(provider.website));
    intelligenceDetail.appendChild(website);
  }
}

function renderIntelligenceSource(provider) {
  const sourceList = document.createElement("dl");
  sourceList.className = "intelligence-source";
  intelligenceRow(sourceList, "Source", provider.source.name);
  intelligenceRow(sourceList, "Origin", provider.source.kind === "manual" ? "Captured by hand" : "Permitted feed");
  if (provider.source.url) intelligenceRow(sourceList, "Source URL", intelligenceLink(provider.source.url));
  intelligenceRow(sourceList, "Captured", intelligenceDate(provider.createdAt));
  intelligenceRow(sourceList, "Last observed", intelligenceDate(provider.lastObservedAt));
  intelligenceDetail.appendChild(sourceList);
}

async function recordOpportunityAssessment(providerId, classification) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(providerId)}/assessment`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        classification,
        summary: `Assessment recorded as ${classification}.`,
        kind: "calculated",
        source: { kind: "manual", name: "Studio assessment", url: null },
      }),
    });
    renderIntelligenceDetail(body.provider);
    setIntelligenceStatus(`Opportunity classified as ${classification}.`, "ok");
    await refreshIntelligence();
    void refreshIntelligenceSummary();
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function renderOpportunityFactors(factors) {
  if (!Array.isArray(factors) || factors.length === 0) return;
  const list = document.createElement("ul");
  list.className = "intelligence-services";
  for (const factor of factors) {
    const item = document.createElement("li");
    const head = document.createElement("div");
    head.className = "intelligence-service-head";
    head.appendChild(intelligenceElement("span", "intelligence-service-name", factor.label));
    head.appendChild(intelligenceElement("span", "intelligence-chip", String(factor.kind)));
    item.appendChild(head);
    item.appendChild(intelligenceElement("p", "intelligence-desc", `${factor.value ?? "—"}${factor.unit ? ` ${factor.unit}` : ""}`));
    if (factor.evidence) item.appendChild(intelligenceElement("p", "intelligence-source-line", factor.evidence));
    list.appendChild(item);
  }
  intelligenceDetail.appendChild(intelligenceElement("h4", "intelligence-section-title", "Evidence factors"));
  intelligenceDetail.appendChild(list);
}

function renderAiInterpretationForm(provider) {
  const aiBlock = document.createElement("div");
  aiBlock.className = "intelligence-capture";
  aiBlock.appendChild(intelligenceElement("h5", "intelligence-section-title", "Record AI interpretation"));
  aiBlock.appendChild(intelligenceElement("p", "intelligence-source-line", "AI interpretation is not confirmed fact. It must be labeled and sourced."));
  const aiInput = document.createElement("textarea");
  aiInput.rows = 3;
  aiInput.maxLength = 2000;
  aiInput.placeholder = "AI-generated interpretation (clearly label assumptions/unverified claims)...";
  aiInput.className = "intelligence-ai-input";
  const aiSource = document.createElement("input");
  aiSource.type = "text";
  aiSource.maxLength = 120;
  aiSource.placeholder = "Source name (e.g. GPT-4o analysis)";
  aiSource.className = "intelligence-ai-input";
  const aiSave = document.createElement("button");
  aiSave.type = "button";
  aiSave.className = "btn-secondary intelligence-mini-btn";
  aiSave.textContent = "Save AI interpretation";
  aiSave.addEventListener("click", () => {
    const summary = aiInput.value.trim();
    const sourceName = aiSource.value.trim();
    if (summary === "" || sourceName === "") { setIntelligenceStatus("AI interpretation and source name are required.", "error"); return; }
    void (async () => {
      try {
        const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(provider.id)}/assessment`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ classification: provider.opportunityClassification ?? "UNCLASSIFIED", summary, kind: "ai", source: { kind: "manual", name: sourceName, url: null } }),
        });
        renderIntelligenceDetail(body.provider);
        setIntelligenceStatus("AI interpretation saved with source attribution.", "ok");
        await refreshIntelligence();
        void refreshIntelligenceSummary();
      } catch (error) { setIntelligenceStatus(error.message, "error"); }
    })();
  });
  aiBlock.append(aiInput, aiSource, aiSave);
  intelligenceDetail.appendChild(aiBlock);
}

function renderIntelligenceOpportunity(provider) {
  intelligenceDetail.appendChild(intelligenceElement("h4", "intelligence-section-title", "Opportunity"));
  const list = document.createElement("dl");
  list.className = "intelligence-source";
  if (provider.opportunityClassification) intelligenceRow(list, "Classification", String(provider.opportunityClassification));
  if (provider.opportunityScore !== null) intelligenceRow(list, "Score", `${provider.opportunityScore} / 100`);
  if (provider.opportunityStatus !== null) intelligenceRow(list, "Status", intelligenceLabel(String(provider.opportunityStatus)));
  if (provider.opportunityConfidence !== null) intelligenceRow(list, "Confidence", intelligenceLabel(String(provider.opportunityConfidence)));
  if (provider.opportunityRationale !== null) intelligenceRow(list, "Rationale", provider.opportunityRationale);
  if (provider.opportunityAssessedAt) intelligenceRow(list, "Assessed", intelligenceDate(provider.opportunityAssessedAt));
  if (list.children.length > 0) intelligenceDetail.appendChild(list);
  else intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-empty", "Not scored yet. Record an opportunity observation or assessment with a source."));

  renderOpportunityFactors(provider.opportunityFactors);

  intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-source-line", "Evidence kinds: observed, calculated, AI interpretation, unverified. Unverified claims are not confirmed demand."));

  const actions = document.createElement("div");
  actions.className = "intelligence-actions";
  for (const cls of ["ESTABLISHED", "EMERGING", "UNDERSERVED", "COMMODITISED"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary intelligence-mini-btn";
    btn.textContent = cls;
    btn.title = `Record ${cls} classification with calculated factors`;
    btn.addEventListener("click", () => { void recordOpportunityAssessment(provider.id, cls); });
    actions.appendChild(btn);
  }
  intelligenceDetail.appendChild(actions);

  renderAiInterpretationForm(provider);
}

function renderIntelligenceServices(services) {
  intelligenceDetail.appendChild(intelligenceElement("h4", "intelligence-section-title", `Services (${services.length})`));
  if (services.length === 0) {
    intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-empty", "No services captured yet."));
    return;
  }
  const list = document.createElement("ul");
  list.className = "intelligence-services";
  for (const service of services) {
    const entry = document.createElement("li");
    const serviceHead = document.createElement("div");
    serviceHead.className = "intelligence-service-head";
    serviceHead.appendChild(intelligenceElement("span", "intelligence-service-name", service.name));
    serviceHead.appendChild(intelligenceElement("span", "intelligence-chip", intelligenceLabel(String(service.pricingModel))));
    entry.appendChild(serviceHead);
    if (service.description) entry.appendChild(intelligenceElement("p", "intelligence-desc", service.description));
    if (service.priceNote) entry.appendChild(intelligenceElement("p", "intelligence-price", service.priceNote));
    entry.appendChild(intelligenceElement("p", "intelligence-source-line", `Source: ${service.source.name}`));
    list.appendChild(entry);
  }
  intelligenceDetail.appendChild(list);
}

function renderIntelligenceHistory(observations) {
  intelligenceDetail.appendChild(intelligenceElement("h4", "intelligence-section-title", `History (${observations.length})`));
  const history = document.createElement("ol");
  history.className = "intelligence-history";
  for (const entry of observations) {
    const item = document.createElement("li");
    const head = document.createElement("div");
    head.className = "intelligence-service-head";
    head.appendChild(intelligenceElement("span", "intelligence-history-value", `${entry.field}: ${entry.value}`));
    head.appendChild(intelligenceElement("span", "intelligence-chip", "observed"));
    item.appendChild(head);
    item.appendChild(intelligenceElement("span", "intelligence-history-meta", `${intelligenceDate(entry.observedAt)} · ${entry.source.name}`));
    history.appendChild(item);
  }
  intelligenceDetail.appendChild(history);
}

function renderIntelligenceDetail(provider) {
  intelligenceDetail.textContent = "";
  if (!provider) {
    intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-empty", "Select a provider to see its record, services, and history."));
    intelligenceObservation.hidden = true;
    return;
  }
  renderIntelligenceRecordHead(provider);
  renderIntelligenceSource(provider);
  renderIntelligenceOpportunity(provider);
  renderIntelligenceServices(provider.services);
  renderIntelligenceHistory(provider.observations);
  intelligenceObservation.hidden = false;
}

function renderIntelligenceRecommendations(summary) {
  if (!intelligenceRecommendations) return;
  intelligenceRecommendations.textContent = "";
  const top = Array.isArray(summary?.topOpportunities) ? summary.topOpportunities.slice(0, 3) : [];
  if (top.length === 0) return;
  intelligenceRecommendations.appendChild(intelligenceElement("h4", "intelligence-section-title", "Recommended opportunities"));
  const list = document.createElement("div");
  list.className = "intelligence-recommendation-list";
  for (const provider of top) {
    const card = document.createElement("div");
    card.className = "intelligence-recommendation";
    const head = document.createElement("div");
    head.className = "intelligence-service-head";
    head.appendChild(intelligenceElement("span", "intelligence-service-name", provider.name));
    const meta = [];
    if (provider.opportunityClassification) meta.push(provider.opportunityClassification);
    if (typeof provider.opportunityScore === "number") meta.push(`score ${provider.opportunityScore}`);
    if (meta.length > 0) head.appendChild(intelligenceElement("span", "intelligence-chip", meta.join(" · ")));
    card.appendChild(head);
    card.appendChild(intelligenceElement("p", "intelligence-source-line", `Sourced: ${provider.source?.name ?? "Unknown source"} · ${intelligenceLabel(String(provider.category))}`));
    const actions = document.createElement("div");
    actions.className = "intelligence-recipe-actions";
    const inspectBtn = document.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "btn-secondary intelligence-mini-btn";
    inspectBtn.textContent = "Inspect";
    inspectBtn.addEventListener("click", () => {
      setIntelligenceMode("builder");
      void selectIntelligenceProvider(provider.id);
    });
    const buildBtn = document.createElement("button");
    buildBtn.type = "button";
    buildBtn.className = "btn-primary intelligence-mini-btn";
    buildBtn.textContent = "Build";
    buildBtn.addEventListener("click", () => {
      void selectIntelligenceProvider(provider.id).then((detail) => {
        prefillStudioFromProvider(detail ?? provider);
      });
    });
    actions.append(inspectBtn, buildBtn);
    card.appendChild(actions);
    list.appendChild(card);
  }
  intelligenceRecommendations.appendChild(list);
}

function renderIntelligenceSummary(summary) {
  intelligenceSummaryBody.textContent = "";
  if (!summary) {
    if (intelligenceRecommendations) intelligenceRecommendations.textContent = "";
    intelligenceSummaryBody.appendChild(intelligenceElement("p", "intelligence-empty", "Summary unavailable."));
    return;
  }
  const stats = document.createElement("div");
  stats.className = "intelligence-stats";
  const items = [
    ["Providers", String(summary.providerCount)],
    ["Services", String(summary.serviceCount)],
    ["Scored", String(summary.scoredCount)],
    ["Avg score", summary.averageScore === null ? "—" : String(summary.averageScore)],
  ];
  for (const [label, value] of items) {
    const card = document.createElement("div");
    card.className = "intelligence-stat";
    card.appendChild(intelligenceElement("span", "intelligence-stat-value", value));
    card.appendChild(intelligenceElement("span", "intelligence-stat-label", label));
    stats.appendChild(card);
  }
  intelligenceSummaryBody.appendChild(stats);

  if (Array.isArray(summary.byStatus) && summary.byStatus.length > 0) {
    const statusLine = document.createElement("p");
    statusLine.className = "intelligence-summary-line";
    statusLine.textContent = `Status: ${summary.byStatus.map((entry) => `${intelligenceLabel(String(entry.status))} ${entry.count}`).join(" · ")}`;
    intelligenceSummaryBody.appendChild(statusLine);
  }
  if (Array.isArray(summary.topOpportunities) && summary.topOpportunities.length > 0) {
    intelligenceSummaryBody.appendChild(intelligenceElement("p", "intelligence-summary-line", `Top opportunities: ${summary.topOpportunities.map((p) => `${p.name} (${p.opportunityScore}${p.opportunityClassification ? `, ${p.opportunityClassification}` : ""})`).join(", ")}`));
  }
  renderIntelligenceRecommendations(summary);
}

async function refreshIntelligenceSummary() {
  try {
    const body = await intelligenceRequest("/api/intelligence/summary");
    renderIntelligenceSummary(body.summary);
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function intelligenceCategoryEntry(category) {
  if (typeof category === "string") return { slug: category, name: intelligenceLabel(category) };
  const slug = typeof category.slug === "string" ? category.slug : "";
  const name = typeof category.name === "string" && category.name.length > 0 ? category.name : intelligenceLabel(slug);
  return { slug, name };
}

function fillIntelligenceCategories(categories) {
  const entries = categories.map(intelligenceCategoryEntry).filter((entry) => entry.slug.length > 0);
  if (intelligenceCategoryCount === entries.length && intelligenceProviderCategory.options.length > 0) return;
  intelligenceCategoryCount = entries.length;
  const previous = intelligenceCategory.value;

  intelligenceCategory.textContent = "";
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "All categories";
  intelligenceCategory.appendChild(allOption);

  intelligenceProviderCategory.textContent = "";
  for (const category of entries) {
    const filterOption = document.createElement("option");
    filterOption.value = category.slug;
    filterOption.textContent = category.name;
    intelligenceCategory.appendChild(filterOption);

    const captureOption = document.createElement("option");
    captureOption.value = category.slug;
    captureOption.textContent = category.name;
    intelligenceProviderCategory.appendChild(captureOption);
  }

  const stillAvailable = [...intelligenceCategory.options].some((option) => option.value === previous);
  if (stillAvailable) intelligenceCategory.value = previous;
}

async function refreshIntelligence() {
  try {
    const category = intelligenceCategory.value;
    const query = category === "" ? "" : `?category=${encodeURIComponent(category)}`;
    const [categoriesBody, providersBody] = await Promise.all([
      intelligenceRequest("/api/intelligence/categories"),
      intelligenceRequest(`/api/intelligence/providers${query}`),
    ]);
    fillIntelligenceCategories(Array.isArray(categoriesBody.categories) ? categoriesBody.categories : []);
    intelligenceProviders = Array.isArray(providersBody.providers) ? providersBody.providers : [];
    renderIntelligenceProviders(intelligenceProviders);

    const stillListed = intelligenceSelectedId !== null
      && intelligenceProviders.some((provider) => provider.id === intelligenceSelectedId);
    if (intelligenceSelectedId !== null && !stillListed) {
      intelligenceSelectedId = null;
      renderIntelligenceDetail(null);
      markIntelligenceSelection(null);
    }
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

async function selectIntelligenceProvider(id) {
  intelligenceSelectedId = id;
  markIntelligenceSelection(id);
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(id)}`);
    renderIntelligenceDetail(body.provider);
    return body.provider;
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
    return null;
  }
}

function toggleIntelligenceCapture() {
  const opening = intelligenceCapture.hidden;
  intelligenceCapture.hidden = !opening;
  intelligenceCaptureToggle.setAttribute("aria-expanded", String(opening));
  const focusTarget = opening
    ? document.getElementById("intelligence-name")
    : intelligenceCaptureToggle;
  if (focusTarget) focusTarget.focus();
}

async function captureIntelligenceProvider(event) {
  event.preventDefault();
  const name = document.getElementById("intelligence-name").value.trim();
  const category = intelligenceProviderCategory.value;
  const sourceName = document.getElementById("intelligence-source-name").value.trim();
  if (name === "" || category === "" || sourceName === "") {
    setIntelligenceStatus("Name, category, and source are required — a record without a source is not saved.", "error");
    return;
  }
  const website = document.getElementById("intelligence-website").value.trim();
  const description = document.getElementById("intelligence-description").value.trim();
  const sourceUrl = document.getElementById("intelligence-source-url").value.trim();

  setIntelligenceStatus("Saving record…", "pending");
  try {
    const body = await intelligenceRequest("/api/intelligence/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        category,
        website: website === "" ? null : website,
        description: description === "" ? null : description,
        source: { kind: "manual", name: sourceName, url: sourceUrl === "" ? null : sourceUrl },
      }),
    });
    intelligenceCapture.reset();
    toggleIntelligenceCapture();
    setIntelligenceStatus(`Captured ${body.provider.name}. Source: ${sourceName}.`, "ok");
    await refreshIntelligence();
    void refreshIntelligenceSummary();
    await selectIntelligenceProvider(body.provider.id);
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

async function recordIntelligenceObservation(event) {
  event.preventDefault();
  if (intelligenceSelectedId === null) return;
  const field = intelligenceObservationField.value;
  const value = intelligenceObservationValue.value.trim();
  const sourceName = intelligenceObservationSource.value.trim();
  const sourceUrl = intelligenceObservationSourceUrl.value.trim();
  if (value === "" || sourceName === "") {
    setIntelligenceStatus("An observation needs a value and a source.", "error");
    return;
  }
  try {
    const body = await intelligenceRequest(
      `/api/intelligence/providers/${encodeURIComponent(intelligenceSelectedId)}/observations`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          field,
          value,
          source: { kind: "manual", name: sourceName, url: sourceUrl === "" ? null : sourceUrl },
        }),
      },
    );
    intelligenceObservation.reset();
    renderIntelligenceDetail(body.provider);
    setIntelligenceStatus(`Recorded ${field} from ${sourceName}.`, "ok");
    await refreshIntelligence();
    void refreshIntelligenceSummary();
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function openIntelligence(opener) {
  if (!intelligenceOverlay.hidden) {
    intelligenceClose.focus();
    return;
  }
  intelligenceOpener = opener instanceof HTMLElement ? opener : modalOpener(intelligenceBtn);
  intelligenceOverlay.hidden = false;
  setModalBackgroundInert(intelligenceOverlay, true);
  setIntelligenceStatus("", "");
  intelligenceClose.focus();
  void refreshIntelligence();
  void refreshIntelligenceSummary();
  void refreshIntelligenceRecipes();
}

function closeIntelligence() {
  if (intelligenceOverlay.hidden) return;
  intelligenceOverlay.hidden = true;
  setModalBackgroundInert(intelligenceOverlay, false);
  if (!intelligenceCapture.hidden) toggleIntelligenceCapture();
  const opener = intelligenceOpener;
  intelligenceOpener = null;
  restoreModalFocus(opener, intelligenceBtn);
}

function parseRecipeTags(value) {
  return value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0).slice(0, 12);
}

function parseRecipeList(value, max = 20) {
  return value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0).slice(0, max);
}

function runAutomationRecipe(recipe, mode) {
  closeIntelligence();
  const isUse = mode === "use";
  const header = isUse
    ? `Use this automation template: ${recipe.name}\n\nBusiness problem: ${recipe.businessProblem || "Not specified"}\nConfiguration requirements: ${recipe.configurationRequirements || "Not specified"}\nDeployment requirements: ${recipe.deploymentRequirements || "Not specified"}\n\nPlease help me configure and run this automation safely. Review requirements before taking action.\n\nTemplate prompt:\n`
    : `Customise this automation template: ${recipe.name}\n\nPlease adapt this automation for my needs. Keep provenance and verification status visible.\n\nTemplate prompt:\n`;
  promptEl.value = `${header}${recipe.prompt}`;
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
  promptEl.focus();
  promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
  if (typeof saveDraft === "function") saveDraft();
}

async function deleteAutomationRecipe(id) {
  try {
    await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(id)}`, { method: "DELETE" });
    setIntelligenceStatus("Recipe deleted.", "ok");
    await refreshIntelligenceRecipes();
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

async function toggleRecipeAuditLog(recipeId, container, button) {
  if (!container.hidden) { container.hidden = true; button.textContent = "Audit log"; return; }
  button.textContent = "Loading...";
  try {
    const body = await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(recipeId)}/lifecycle`);
    container.textContent = "";
    const events = Array.isArray(body.events) ? body.events : [];
    if (events.length === 0) container.appendChild(intelligenceElement("p", "intelligence-source-line", "No lifecycle events."));
    for (const e of events) {
      const from = e.fromState ? String(e.fromState) : "created";
      const note = e.note ? ` (${e.note})` : "";
      const evidence = e.evidence ? ` [evidence: ${e.evidence}]` : "";
      const src = e.source?.name ? ` - source: ${e.source.name}` : "";
      container.appendChild(intelligenceElement("p", "intelligence-source-line", `${e.createdAt ? intelligenceDate(e.createdAt) : ""}: ${from} -> ${String(e.toState || "unknown")}${note}${evidence}${src}`));
    }
    container.hidden = false; button.textContent = "Hide audit";
  } catch (error) { button.textContent = "Audit log"; setIntelligenceStatus(error.message, "error"); }
}

function buildRecipeLifecycleRow(recipe) {
  const row = document.createElement("div");
  row.className = "intelligence-recipe-actions";
  const select = document.createElement("select");
  select.className = "intelligence-ai-input"; select.style.width = "auto"; select.style.flex = "1";
  for (const state of ["DRAFT", "CONFIGURATION", "TESTING", "APPROVED"]) {
    const opt = document.createElement("option"); opt.value = state; opt.textContent = state; if (state === recipe.lifecycleState) opt.selected = true; select.appendChild(opt);
  }
  const evidence = document.createElement("input");
  evidence.type = "text"; evidence.className = "intelligence-ai-input"; evidence.placeholder = "Approval evidence (required for APPROVED)"; evidence.maxLength = 2000; evidence.style.flex = "2";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "btn-secondary intelligence-mini-btn"; btn.textContent = "Set state"; btn.title = "Design-time lifecycle transition (ACTIVE/MONITORING gated)";
  btn.addEventListener("click", () => { void (async () => {
    try {
      await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(recipe.id)}/lifecycle`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ toState: select.value, note: "Updated from Studio UI", evidence: evidence.value.trim() || null, source: { kind: "manual", name: "Studio UI", url: null } }),
      });
      setIntelligenceStatus(`Lifecycle set to ${select.value}.`, "ok"); await refreshIntelligenceRecipes();
    } catch (error) { setIntelligenceStatus(error.message, "error"); }
  })(); });
  row.append(select, evidence, btn); return row;
}

function recipeReadinessCues(recipe) {
  const cues = [];
  const unbound = (Array.isArray(recipe.credentialRefs) ? recipe.credentialRefs : []).filter((r) => r.required && r.bindingStatus === "unbound").length;
  if (unbound > 0) cues.push(`${unbound} required credential ref(s) unbound`);
  const authPerms = (Array.isArray(recipe.permissionManifest) ? recipe.permissionManifest : []).filter((p) => p.requiresExplicitAuthorization).length;
  if (authPerms > 0) cues.push(`${authPerms} permission(s) require explicit authorization`);
  if (recipe.lifecycleState !== "APPROVED") cues.push(`lifecycle ${recipe.lifecycleState || "DRAFT"} (design-time only)`);
  return cues;
}
async function exportRecipeAuditLog(recipe) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(recipe.id)}/lifecycle`); const events = Array.isArray(body.events) ? body.events : []; const la = events.find((e) => e.toState === "APPROVED" && e.evidence);
    const report = { exportedAt: new Date().toISOString(), recipe: { id: recipe.id, name: recipe.name, version: recipe.version, lifecycleState: recipe.lifecycleState, verificationStatus: recipe.verificationStatus }, readiness: recipeReadinessCues(recipe), latestApproval: la ? { at: la.createdAt, evidence: la.evidence, source: la.source?.name ?? null, note: la.note ?? null } : null, credentialRefs: recipe.credentialRefs ?? [], permissionManifest: recipe.permissionManifest ?? [], events, note: "Design-time audit export. No secret values. No runtime execution enabled." };
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" })); a.download = `automation-audit-${recipe.id}.json`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href); setIntelligenceStatus("Automation audit exported.", "ok");
  } catch (error) { setIntelligenceStatus(error.message, "error"); }
}

function renderIntelligenceRecipes(recipes) {
  intelligenceRecipes.textContent = "";
  if (!Array.isArray(recipes) || recipes.length === 0) {
    intelligenceRecipes.appendChild(intelligenceElement("p", "intelligence-empty", "No automation recipes yet. Save one to reuse a prompt."));
    return;
  }
  for (const recipe of recipes) {
    const card = document.createElement("div");
    card.className = "intelligence-recipe";
    const head = document.createElement("div");
    head.className = "intelligence-service-head";
    head.appendChild(intelligenceElement("span", "intelligence-service-name", recipe.name));
    const status = document.createElement("span");
    status.className = "intelligence-chip";
    status.textContent = `${recipe.verificationStatus || "draft"} · v${recipe.version || "1.0.0"} · ${recipe.lifecycleState || "DRAFT"}`;
    head.appendChild(status);
    card.appendChild(head);

    if (recipe.description) card.appendChild(intelligenceElement("p", "intelligence-desc", recipe.description));
    if (recipe.businessProblem) card.appendChild(intelligenceElement("p", "intelligence-source-line", `Problem: ${recipe.businessProblem}`));
    const meta = [];
    if (recipe.technicalComplexity) meta.push(`Complexity: ${recipe.technicalComplexity}`);
    if (recipe.estimatedOperatingCost) meta.push(`Cost: ${recipe.estimatedOperatingCost}`);
    if (recipe.creatorPublisher) meta.push(`Publisher: ${recipe.creatorPublisher}`);
    if (meta.length > 0) card.appendChild(intelligenceElement("p", "intelligence-source-line", meta.join(" · ")));
    if (Array.isArray(recipe.requiredIntegrations) && recipe.requiredIntegrations.length > 0) {
      card.appendChild(intelligenceElement("p", "intelligence-source-line", `Integrations: ${recipe.requiredIntegrations.join(", ")}`));
    }
    if (Array.isArray(recipe.requiredAiModels) && recipe.requiredAiModels.length > 0) {
      card.appendChild(intelligenceElement("p", "intelligence-source-line", `AI models: ${recipe.requiredAiModels.join(", ")}`));
    }
    if (Array.isArray(recipe.credentialRefs) && recipe.credentialRefs.length > 0) {
      const refs = recipe.credentialRefs.map((r) => {
        const status = r.bindingStatus && r.bindingStatus !== "unbound" ? ` [${r.bindingStatus}]` : " [unbound]";
        return `${r.name}${r.envVar ? ` (${r.envVar})` : ""}${r.required ? " *" : ""}${status}`;
      }).join(", ");
      card.appendChild(intelligenceElement("p", "intelligence-source-line", `Credential refs (design-time, no secrets): ${refs}`));
    }
    if (Array.isArray(recipe.permissionManifest) && recipe.permissionManifest.length > 0) {
      const perms = recipe.permissionManifest.map((p) => `${p.system}:${p.action}${p.requiresExplicitAuthorization ? " [auth]" : ""}`).join(", ");
      card.appendChild(intelligenceElement("p", "intelligence-source-line", `Permissions: ${perms}`));
    }
    if (Array.isArray(recipe.tags) && recipe.tags.length > 0) {
      card.appendChild(intelligenceElement("p", "intelligence-source-line", `Tags: ${recipe.tags.join(", ")}`));
    }
    const readinessCues = recipeReadinessCues(recipe);
    if (readinessCues.length > 0) card.appendChild(intelligenceElement("p", "intelligence-source-line", `Readiness: ${readinessCues.join("; ")}. No runtime execution enabled.`));
    card.appendChild(intelligenceElement("p", "intelligence-source-line", `Source: ${recipe.source.name}`));

    card.appendChild(buildRecipeLifecycleRow(recipe));

    const auditLog = document.createElement("div");
    auditLog.className = "intelligence-audit-log";
    auditLog.hidden = true;

    const actions = document.createElement("div");
    actions.className = "intelligence-recipe-actions";
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "btn-primary intelligence-mini-btn";
    useBtn.textContent = "Use automation";
    useBtn.addEventListener("click", () => runAutomationRecipe(recipe, "use"));
    const customBtn = document.createElement("button");
    customBtn.type = "button";
    customBtn.className = "btn-secondary intelligence-mini-btn";
    customBtn.textContent = "Customise";
    customBtn.addEventListener("click", () => runAutomationRecipe(recipe, "customise"));
    const auditBtn = document.createElement("button");
    auditBtn.type = "button";
    auditBtn.className = "btn-secondary intelligence-mini-btn";
    auditBtn.textContent = "Audit log";
    auditBtn.addEventListener("click", () => { void toggleRecipeAuditLog(recipe.id, auditLog, auditBtn); });
    const exportAuditBtn = document.createElement("button");
    exportAuditBtn.type = "button";
    exportAuditBtn.className = "btn-secondary intelligence-mini-btn";
    exportAuditBtn.textContent = "Export audit";
    exportAuditBtn.addEventListener("click", () => { void exportRecipeAuditLog(recipe); });
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-secondary intelligence-mini-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => { void deleteAutomationRecipe(recipe.id); });
    actions.append(useBtn, customBtn, auditBtn, exportAuditBtn, delBtn);
    card.appendChild(actions);
    card.appendChild(auditLog);
    intelligenceRecipes.appendChild(card);
  }
}

async function refreshIntelligenceRecipes() {
  try {
    const body = await intelligenceRequest("/api/intelligence/automations");
    renderIntelligenceRecipes(body.recipes);
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function toggleIntelligenceRecipeForm() {
  const opening = intelligenceRecipeForm.hidden;
  intelligenceRecipeForm.hidden = !opening;
  intelligenceRecipeToggle.setAttribute("aria-expanded", String(opening));
  if (opening) document.getElementById("intelligence-recipe-name").focus();
}

async function captureIntelligenceRecipe(event) {
  event.preventDefault();
  const name = document.getElementById("intelligence-recipe-name").value.trim();
  const prompt = document.getElementById("intelligence-recipe-prompt").value.trim();
  const sourceName = document.getElementById("intelligence-recipe-source").value.trim();
  if (name === "" || prompt === "" || sourceName === "") {
    setIntelligenceStatus("Recipe name, prompt, and source are required.", "error");
    return;
  }
  const complexity = document.getElementById("intelligence-recipe-complexity").value;
  try {
    await intelligenceRequest("/api/intelligence/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        description: document.getElementById("intelligence-recipe-description").value.trim() || null,
        businessProblem: document.getElementById("intelligence-recipe-problem").value.trim() || null,
        intendedUsers: parseRecipeList(document.getElementById("intelligence-recipe-users").value),
        requiredIntegrations: parseRecipeList(document.getElementById("intelligence-recipe-integrations").value, 30),
        requiredAiModels: parseRecipeList(document.getElementById("intelligence-recipe-models").value),
        configurationRequirements: document.getElementById("intelligence-recipe-config").value.trim() || null,
        estimatedOperatingCost: document.getElementById("intelligence-recipe-cost").value.trim() || null,
        technicalComplexity: complexity === "" ? null : complexity,
        deploymentRequirements: document.getElementById("intelligence-recipe-deployment").value.trim() || null,
        verificationStatus: document.getElementById("intelligence-recipe-verification").value || "draft",
        version: document.getElementById("intelligence-recipe-version").value.trim() || null,
        creatorPublisher: document.getElementById("intelligence-recipe-publisher").value.trim() || null,
        prompt,
        tags: parseRecipeTags(document.getElementById("intelligence-recipe-tags").value),
        source: {
          kind: "manual",
          name: sourceName,
          url: document.getElementById("intelligence-recipe-source-url").value.trim() || null,
        },
      }),
    });
    intelligenceRecipeForm.reset();
    intelligenceRecipeForm.hidden = true;
    intelligenceRecipeToggle.setAttribute("aria-expanded", "false");
    setIntelligenceStatus(`Saved recipe "${name}".`, "ok");
    await refreshIntelligenceRecipes();
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function prefillComposerFromProblem(mode) {
  const problem = intelligenceProblemInput ? intelligenceProblemInput.value.trim() : "";
  if (problem === "") {
    setIntelligenceStatus("Describe the business problem first.", "error");
    return;
  }
  const isBuild = mode === "build";
  const prompt = isBuild
    ? `Build an automation for this business problem:\n\n${problem}\n\nRequirements:\n- Use evidence from captured market intelligence when relevant.\n- Clearly label assumptions and unverified claims.\n- Identify required integrations, credentials, and deployment requirements before implementation.\n- Do not take destructive or financial actions without explicit user authorization.`
    : `Research this business problem using captured market intelligence and evidence-first reasoning:\n\n${problem}\n\nRequirements:\n- Distinguish observed facts, calculated signals, AI interpretation, and unverified claims.\n- Do not fabricate marketplace data or demand.\n- Recommend whether to use an existing automation, customise one, or build new.`;
  closeIntelligence();
  promptEl.value = prompt;
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
  promptEl.focus();
  promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
  if (typeof saveDraft === "function") saveDraft();
}

if (intelligenceModeBusiness) intelligenceModeBusiness.addEventListener("click", () => setIntelligenceMode("business"));
if (intelligenceModeBuilder) intelligenceModeBuilder.addEventListener("click", () => setIntelligenceMode("builder"));
if (intelligenceProblemResearch) intelligenceProblemResearch.addEventListener("click", () => prefillComposerFromProblem("research"));
if (intelligenceProblemBuild) intelligenceProblemBuild.addEventListener("click", () => prefillComposerFromProblem("build"));

intelligenceBtn.addEventListener("click", () => openIntelligence(intelligenceBtn));
intelligenceClose.addEventListener("click", closeIntelligence);
intelligenceOverlay.addEventListener("mousedown", (event) => {
  if (event.target === intelligenceOverlay) closeIntelligence();
});
intelligenceSearch.addEventListener("input", () => renderIntelligenceProviders(intelligenceProviders));
intelligenceCategory.addEventListener("change", () => {
  void refreshIntelligence();
});
intelligenceSummaryRefresh.addEventListener("click", () => {
  void refreshIntelligenceSummary();
});
intelligenceCaptureToggle.addEventListener("click", toggleIntelligenceCapture);
document.getElementById("intelligence-capture-cancel").addEventListener("click", toggleIntelligenceCapture);
intelligenceCapture.addEventListener("submit", (event) => {
  void captureIntelligenceProvider(event);
});
intelligenceObservation.addEventListener("submit", (event) => {
  void recordIntelligenceObservation(event);
});
intelligenceRecipeToggle.addEventListener("click", toggleIntelligenceRecipeForm);
document.getElementById("intelligence-recipe-cancel").addEventListener("click", toggleIntelligenceRecipeForm);
intelligenceRecipeForm.addEventListener("submit", (event) => {
  void captureIntelligenceRecipe(event);
});

renderIntelligenceDetail(null);
