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

let intelligenceProviders = [];
let intelligenceSelectedId = null;
let intelligenceCategoryCount = -1;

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
    item.appendChild(
      intelligenceElement(
        "span",
        "intelligence-item-meta",
        `${intelligenceLabel(String(provider.category))}${score} · from ${provider.source.name}`,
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
  if (provider.opportunityScore !== null) lines.push(`Opportunity score: ${provider.opportunityScore}/100`);
  if (provider.opportunityStatus !== null) lines.push(`Opportunity status: ${intelligenceLabel(String(provider.opportunityStatus))}`);
  if (provider.opportunityConfidence !== null) lines.push(`Opportunity confidence: ${intelligenceLabel(String(provider.opportunityConfidence))}`);
  if (provider.opportunityRationale !== null) lines.push(`Opportunity rationale: ${provider.opportunityRationale}`);
  lines.push(`Source: ${provider.source.name}${provider.source.url ? ` (${provider.source.url})` : ""}`);
  if (Array.isArray(provider.services) && provider.services.length > 0) {
    lines.push("", "Known services:");
    for (const service of provider.services.slice(0, 6)) {
      lines.push(`- ${service.name} (${intelligenceLabel(String(service.pricingModel))})${service.priceNote ? `: ${service.priceNote}` : ""} — source: ${service.source.name}`);
    }
  }
  lines.push("", "I want to build a product opportunity inspired by this gap. Propose a focused MVP, key user flow, and what to validate first. Keep claims grounded in the sourced facts above.");
  return lines.join("\n");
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

function renderIntelligenceRecordHead(provider) {
  const head = document.createElement("div");
  head.className = "intelligence-record-head";
  head.appendChild(intelligenceElement("h3", "", provider.name));
  head.appendChild(intelligenceElement("span", "intelligence-chip", intelligenceLabel(String(provider.category))));
  intelligenceDetail.appendChild(head);
  const actions = document.createElement("div");
  actions.className = "intelligence-actions";
  const buildBtn = document.createElement("button");
  buildBtn.type = "button";
  buildBtn.className = "btn-primary intelligence-build-btn";
  buildBtn.textContent = "Build in Studio";
  buildBtn.title = "Prefill the Studio composer with sourced context from this record";
  buildBtn.addEventListener("click", () => prefillStudioFromProvider(provider));
  actions.appendChild(buildBtn);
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

function renderIntelligenceOpportunity(provider) {
  intelligenceDetail.appendChild(intelligenceElement("h4", "intelligence-section-title", "Opportunity"));
  const hasAssessment = provider.opportunityScore !== null
    || provider.opportunityStatus !== null
    || provider.opportunityConfidence !== null
    || provider.opportunityRationale !== null;
  if (!hasAssessment) {
    intelligenceDetail.appendChild(intelligenceElement("p", "intelligence-empty", "Not scored yet. Record an opportunity observation with a source."));
    return;
  }
  const list = document.createElement("dl");
  list.className = "intelligence-source";
  if (provider.opportunityScore !== null) intelligenceRow(list, "Score", `${provider.opportunityScore} / 100`);
  if (provider.opportunityStatus !== null) intelligenceRow(list, "Status", intelligenceLabel(String(provider.opportunityStatus)));
  if (provider.opportunityConfidence !== null) intelligenceRow(list, "Confidence", intelligenceLabel(String(provider.opportunityConfidence)));
  if (provider.opportunityRationale !== null) intelligenceRow(list, "Rationale", provider.opportunityRationale);
  intelligenceDetail.appendChild(list);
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
    item.appendChild(intelligenceElement("span", "intelligence-history-value", `${entry.field}: ${entry.value}`));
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

function renderIntelligenceSummary(summary) {
  intelligenceSummaryBody.textContent = "";
  if (!summary) {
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
    intelligenceSummaryBody.appendChild(intelligenceElement("p", "intelligence-summary-line", `Top opportunities: ${summary.topOpportunities.map((p) => `${p.name} (${p.opportunityScore})`).join(", ")}`));
  }
}

async function refreshIntelligenceSummary() {
  try {
    const body = await intelligenceRequest("/api/intelligence/summary");
    renderIntelligenceSummary(body.summary);
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function fillIntelligenceCategories(categories) {
  if (intelligenceCategoryCount === categories.length) return;
  intelligenceCategoryCount = categories.length;
  const previous = intelligenceCategory.value;

  intelligenceCategory.textContent = "";
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "All categories";
  intelligenceCategory.appendChild(allOption);

  intelligenceProviderCategory.textContent = "";
  for (const category of categories) {
    const label = intelligenceLabel(category);
    const filterOption = document.createElement("option");
    filterOption.value = category;
    filterOption.textContent = label;
    intelligenceCategory.appendChild(filterOption);

    const captureOption = document.createElement("option");
    captureOption.value = category;
    captureOption.textContent = label;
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
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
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

renderIntelligenceDetail(null);
