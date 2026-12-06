// Evidence-backed prompt builders: turn a captured provider record or a
// generated report into composer text. Pure string building - no DOM, no
// fetch - so the claims stay exactly what the store captured: observed,
// calculated, AI interpretation, and unverified stay labeled, and nothing
// is fabricated. Helpers (intelligenceLabel, intelligenceDate) come from
// app-intelligence.js, which loads first.

// The business problem is the user's own words, so it is labeled as a stated
// requirement and kept separate from the sourced facts below it. An empty
// problem adds nothing, which keeps the Builder-mode record path unchanged.
function appendStatedProblem(lines, problem) {
  const text = typeof problem === "string" ? problem.trim() : "";
  if (text === "") return;
  lines.push("", "Business problem (stated by you, not market evidence):", text);
}

function buildStudioPromptFromProvider(provider, problem) {
  const lines = [
    `Research-backed build brief: ${provider.name}`,
    "",
    `Category: ${intelligenceLabel(String(provider.category))}`,
  ];
  appendStatedProblem(lines, problem);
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
    const aiFactors = provider.opportunityFactors.filter((f) => f.kind === "ai").slice(0, 5);
    if (aiFactors.length > 0) {
      lines.push("", "Captured AI interpretations (cite as not confirmed fact; do not fabricate):");
      for (const f of aiFactors) lines.push(`- [AI] ${f.label}: ${f.value ?? "n/a"}${f.evidence ? ` (${f.evidence})` : ""}`);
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

function buildImplementationPlanPrompt(provider, problem) {
  const lines = [
    `Implementation plan brief: ${provider.name}`,
    "",
    `Category: ${intelligenceLabel(String(provider.category))}`,
  ];
  appendStatedProblem(lines, problem);
  if (provider.opportunityClassification) lines.push(`Classification: ${provider.opportunityClassification} (evidence-labeled, not a guarantee)`);
  if (provider.opportunityScore !== null) lines.push(`Opportunity score: ${provider.opportunityScore}/100`);
  lines.push(`Source: ${provider.source.name}${provider.source.url ? ` (${provider.source.url})` : ""}`);
  if (Array.isArray(provider.opportunityFactors) && provider.opportunityFactors.length > 0) {
    lines.push("", "Evidence factors:");
    for (const factor of provider.opportunityFactors.slice(0, 8)) {
      lines.push(`- [${factor.kind}] ${factor.label}: ${factor.value ?? "n/a"}${factor.unit ? ` ${factor.unit}` : ""}`);
    }
    const aiFactors = provider.opportunityFactors.filter((f) => f.kind === "ai").slice(0, 5);
    if (aiFactors.length > 0) {
      lines.push("", "Captured AI interpretations (cite as not confirmed fact; do not fabricate):");
      for (const f of aiFactors) lines.push(`- [AI] ${f.label}: ${f.value ?? "n/a"}${f.evidence ? ` (${f.evidence})` : ""}`);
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
    const aiFactors = provider.opportunityFactors.filter((f) => f.kind === "ai").slice(0, 5);
    if (aiFactors.length > 0) {
      lines.push("", "Captured AI interpretations (cite as not confirmed fact; do not fabricate):");
      for (const f of aiFactors) lines.push(`- [AI] ${f.label}: ${f.value ?? "n/a"}${f.evidence ? ` (${f.evidence})` : ""}`);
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
