// Workspace summary: the counts, status mix, and recommended opportunities
// panel that both workspace modes show above their own content. This is the
// Business workspace's discovery surface - a business user reads it to decide
// what to inspect or build, without opening the Builder record browser.
// Rendering is textContent-only; helpers and element refs come from
// app-intelligence.js, which loads first.

function buildRecommendationAction(text, cls, title, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = cls;
  button.textContent = text;
  button.title = title;
  button.addEventListener("click", onClick);
  return button;
}

function buildRecommendationCard(provider) {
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
  const sourceName = provider.source?.name ?? "Unknown source";
  const sourceOrigin = provider.source?.kind === "manual" ? "Captured by hand" : provider.source?.kind === "feed" ? "Permitted feed" : "unknown origin";
  card.appendChild(intelligenceElement("p", "intelligence-source-line", `Sourced: ${sourceName} (${sourceOrigin}) · ${intelligenceLabel(String(provider.category))}`));
  const actions = document.createElement("div");
  actions.className = "intelligence-recipe-actions";
  actions.append(
    buildRecommendationAction("Inspect", "btn-secondary intelligence-mini-btn", "Open this provider record", () => {
      setIntelligenceMode("builder");
      void selectIntelligenceProvider(provider.id);
    }),
    buildRecommendationAction("Plan", "btn-secondary intelligence-mini-btn", "Prefill an implementation plan", () => {
      const problem = statedBusinessProblem();
      void selectIntelligenceProvider(provider.id).then((detail) => {
        prefillComposerWithText(buildImplementationPlanPrompt(detail ?? provider, problem));
      });
    }),
    buildRecommendationAction("Agent", "btn-secondary intelligence-mini-btn", "Run the Market Intelligence agent for this record", () => {
      setIntelligenceMode("builder");
      void selectIntelligenceProvider(provider.id).then(() => {
        if (typeof focusIntelligenceAgentRun === "function") focusIntelligenceAgentRun();
      });
    }),
    buildRecommendationAction("Build", "btn-primary intelligence-mini-btn", "Prefill the Studio composer", () => {
      const problem = statedBusinessProblem();
      void selectIntelligenceProvider(provider.id).then((detail) => {
        prefillStudioFromProvider(detail ?? provider, problem);
      });
    }),
  );
  card.appendChild(actions);
  return card;
}

function renderIntelligenceRecommendations(summary) {
  if (!intelligenceRecommendations) return;
  intelligenceRecommendations.textContent = "";
  const top = Array.isArray(summary?.topOpportunities) ? summary.topOpportunities.slice(0, 3) : [];
  if (top.length === 0) return;
  intelligenceRecommendations.appendChild(intelligenceElement("h4", "intelligence-section-title", "Recommended opportunities"));
  const list = document.createElement("div");
  list.className = "intelligence-recommendation-list";
  for (const provider of top) list.appendChild(buildRecommendationCard(provider));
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
