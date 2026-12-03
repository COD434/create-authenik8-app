import type {
  AgentEvidence,
  IntelligenceReport,
  IntelligenceReportSection,
  MarketSource,
  OpportunitySnapshot,
  ProviderDetail,
} from "./types.js";

function collectReportSources(detail: ProviderDetail, snapshots: OpportunitySnapshot[], agentEvidence: AgentEvidence[]): MarketSource[] {
  const sources = new Map<string, MarketSource>();
  const add = (source: MarketSource) => { sources.set(source.id, source); };
  add(detail.source);
  for (const service of detail.services) add(service.source);
  for (const observation of detail.observations) add(observation.source);
  for (const snapshot of snapshots) add(snapshot.source);
  for (const artifact of agentEvidence) add(artifact.source);
  return [...sources.values()];
}

function buildReportNextActions(detail: ProviderDetail, snapshots: OpportunitySnapshot[], agentEvidence: AgentEvidence[]): string[] {
  const actions: string[] = [];
  if (!detail.opportunityClassification) {
    actions.push("Classify the opportunity (ESTABLISHED/EMERGING/UNDERSERVED/COMMODITISED) using sourced evidence.");
  }
  if (detail.services.length === 0) {
    actions.push("Capture at least one service with pricing/deliverables and source attribution.");
  }
  if (detail.observations.length < 3) {
    actions.push("Add more sourced observations to improve evidence quality before making build decisions.");
  }
  if (snapshots.some((s) => s.kind === "ai") || detail.opportunityFactors.some((f) => f.kind === "ai")) {
    actions.push("Review captured AI interpretations as hypotheses only; validate with observed evidence before acting. Do not treat AI output as confirmed fact.");
  }
  if (agentEvidence.length > 0) {
    actions.push("Confirm agent-run artifacts against observed evidence before citing them; they are AI interpretation, not confirmed demand.");
  }
  if (detail.opportunityClassification === "UNDERSERVED" || detail.opportunityClassification === "EMERGING") {
    actions.push("Draft a scoped MVP plan in Studio; identify integrations, credentials, and validation signals.");
  }
  if (detail.opportunityClassification === "COMMODITISED") {
    actions.push("Validate differentiation before building; avoid treating commodity supply as unmet demand.");
  }
  if (actions.length === 0) actions.push("Review evidence and decide: monitor, customise an existing automation, or plan a build.");
  return actions.map((line) => `- ${line}`);
}

/** Step 5 (ADR-0010): agent-run artifacts, always labeled as interpretation. */
function buildAgentEvidenceLines(agentEvidence: AgentEvidence[]): string[] {
  return agentEvidence.slice(0, 5).map((artifact) => {
    const who = artifact.model ? `${artifact.agent} / ${artifact.model}` : artifact.agent;
    const run = artifact.runRef ? ` run=${artifact.runRef}` : "";
    return `- [AI interpretation, not confirmed fact] ${who}${run}: ${artifact.note} (source: ${artifact.source.name}, ${artifact.createdAt})`;
  });
}

function buildReportSections(detail: ProviderDetail, snapshots: OpportunitySnapshot[], agentEvidence: AgentEvidence[]): IntelligenceReportSection[] {
  const observedLines = [
    `Provider: ${detail.name} (${detail.category})`,
    `Provider source: ${detail.source.name}${detail.source.url ? ` (${detail.source.url})` : ""}`,
    `Services captured: ${detail.services.length}`,
    `Observations captured: ${detail.observations.length}`,
  ];
  if (detail.website) observedLines.push(`Website: ${detail.website}`);
  if (detail.description) observedLines.push(`Description: ${detail.description}`);
  const serviceLines = detail.services.slice(0, 10).map((service) => {
    const bits = [service.name, `pricing=${service.pricingModel}`];
    if (service.priceNote) bits.push(`price=${service.priceNote}`);
    bits.push(`source=${service.source.name}`);
    return `- ${bits.join(" | ")}`;
  });
  const factorLines = detail.opportunityFactors.map((factor) => {
    const value = factor.value === null ? "n/a" : String(factor.value);
    return `- [${factor.kind}] ${factor.label}: ${value}${factor.unit ? ` ${factor.unit}` : ""}${factor.evidence ? ` - ${factor.evidence}` : ""}`;
  });
  const snapshotLines = snapshots.slice(0, 5).map((snap) =>
    `- ${snap.createdAt}: ${snap.classification ?? "UNCLASSIFIED"} score=${snap.score ?? "n/a"} confidence=${snap.confidence ?? "n/a"} status=${snap.status ?? "n/a"} kind=${snap.kind} source=${snap.source.name}`);
  const aiLines = snapshots.filter((snap) => snap.kind === "ai").slice(0, 5).map((snap) =>
    `- [AI interpretation, not confirmed fact] ${snap.summary ?? "No summary"} (source: ${snap.source.name}, ${snap.createdAt})`);
  const agentLines = buildAgentEvidenceLines(agentEvidence);

  const sections: IntelligenceReportSection[] = [{ title: "Observed facts", kind: "observed", lines: observedLines }];
  if (serviceLines.length > 0) sections.push({ title: "Observed services", kind: "observed", lines: serviceLines });
  if (factorLines.length > 0) sections.push({ title: "Opportunity factors", kind: "calculated", lines: factorLines });
  if (aiLines.length > 0) sections.push({ title: "AI interpretations (not confirmed fact)", kind: "ai", lines: aiLines });
  if (agentLines.length > 0) sections.push({ title: "Agent-run artifacts (AI interpretation, not confirmed fact)", kind: "ai", lines: agentLines });
  if (snapshotLines.length > 0) sections.push({ title: "Assessment history", kind: "calculated", lines: snapshotLines });
  sections.push({ title: "Recommended next actions", kind: "calculated", lines: buildReportNextActions(detail, snapshots, agentEvidence) });
  return sections;
}

export function buildProviderReport(detail: ProviderDetail, snapshots: OpportunitySnapshot[], agentEvidence: AgentEvidence[]): IntelligenceReport {
  const summary = detail.opportunityClassification
    ? `${detail.name} is currently classified as ${detail.opportunityClassification} with score ${detail.opportunityScore ?? "n/a"} (${detail.opportunityConfidence ?? "unknown confidence"}).`
    : `${detail.name} has no opportunity classification yet; report contains observed facts only.`;
  return {
    providerId: detail.id,
    providerName: detail.name,
    generatedAt: new Date().toISOString(),
    classification: detail.opportunityClassification,
    score: detail.opportunityScore,
    confidence: detail.opportunityConfidence,
    status: detail.opportunityStatus,
    summary,
    sections: buildReportSections(detail, snapshots, agentEvidence),
    sources: collectReportSources(detail, snapshots, agentEvidence),
    caveats: [
      "This report is generated from captured records only. It does not scrape or fabricate marketplace data.",
      "Provider-level metrics (reviews/orders/rating) are not service-specific demand unless explicitly captured as such.",
      "AI interpretations, if present, must be treated as interpretation and not confirmed fact.",
      "Unverified claims are not confirmed demand.",
    ],
  };
}
