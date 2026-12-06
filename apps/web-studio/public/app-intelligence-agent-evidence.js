// Agent-run artifacts (ADR-0010): what a Studio or subagent run produced for
// the selected provider, captured as sourced evidence and always labeled AI
// interpretation. This module renders and captures only - the store keeps the
// SQL, and the row decoder fixes the kind as "ai" so nothing here can relabel
// agent output as observed fact.

function buildAgentEvidenceItem(artifact) {
  const item = document.createElement("div");
  item.className = "intelligence-service";
  const head = document.createElement("div");
  head.className = "intelligence-service-head";
  const who = artifact.model ? `${artifact.agent} / ${artifact.model}` : artifact.agent;
  head.appendChild(intelligenceElement("span", "intelligence-service-name", who));
  head.appendChild(intelligenceElement("span", "intelligence-chip", "AI interpretation"));
  item.appendChild(head);
  item.appendChild(intelligenceElement("p", "intelligence-desc", artifact.note));
  const meta = [intelligenceDate(artifact.createdAt), `source: ${artifact.source.name}`];
  if (artifact.runRef) meta.push(`run: ${artifact.runRef}`);
  item.appendChild(intelligenceElement("p", "intelligence-source-line", `${meta.join(" · ")} · not confirmed fact`));
  return item;
}

async function refreshIntelligenceAgentEvidence(providerId, container) {
  try {
    const body = await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(providerId)}/agent-evidence`);
    container.textContent = "";
    const evidence = Array.isArray(body.evidence) ? body.evidence : [];
    if (evidence.length === 0) {
      container.appendChild(intelligenceElement("p", "intelligence-empty", "No agent-run artifacts captured yet."));
      return;
    }
    for (const artifact of evidence) container.appendChild(buildAgentEvidenceItem(artifact));
  } catch (error) {
    container.textContent = "";
    container.appendChild(intelligenceElement("p", "intelligence-empty", `Could not load agent-run artifacts: ${error.message}`));
  }
}

function buildAgentEvidenceField(placeholder, value) {
  const field = document.createElement("input");
  field.type = "text";
  field.maxLength = 120;
  field.placeholder = placeholder;
  field.className = "intelligence-ai-input";
  if (value !== undefined) field.value = value;
  return field;
}

function buildAgentEvidenceFields() {
  const note = document.createElement("textarea");
  note.rows = 3;
  note.maxLength = 2000;
  note.placeholder = "Verbatim agent output: findings, caveats, open questions...";
  note.className = "intelligence-ai-input";
  return {
    note,
    agent: buildAgentEvidenceField("Agent (e.g. Studio build agent)", "Studio agent"),
    model: buildAgentEvidenceField("Model label (optional)"),
    runRef: buildAgentEvidenceField("Run reference (optional, e.g. session id)"),
    sourceName: buildAgentEvidenceField("Source name (e.g. Studio agent run)"),
  };
}

// Last successful agent run, kept here (not in the DOM) so a detail re-render
// cannot lose output that the user still wants to cite. The kind stays "ai"
// by construction: this text is agent output, never observed fact.
let lastAgentRunOutput = "";
let lastAgentRunProviderId = null;

function rememberAgentRunOutput(providerId, text) {
  lastAgentRunProviderId = providerId;
  lastAgentRunOutput = typeof text === "string" ? text : "";
}

/** Output of the last run for this provider, or "" when there is none. */
function agentRunOutputFor(providerId) {
  return lastAgentRunProviderId === providerId ? lastAgentRunOutput : "";
}

function fillNoteFromLastAgentRun(note) {
  // The intelligence run panel stores its output here so it survives detail
  // re-renders; the build modal's output window is the fallback.
  const fallback = document.getElementById("agent-output");
  const fallbackText = fallback ? fallback.textContent.trim() : "";
  const text = lastAgentRunOutput.trim() !== "" ? lastAgentRunOutput.trim() : fallbackText;
  if (text === "") {
    setIntelligenceStatus("No agent output yet. Run the agent first, or type the artifact.", "error");
    return;
  }
  note.value = text.slice(-2000);
  setIntelligenceStatus("Filled from the last agent run. Trim it to the finding you want to cite.", "ok");
  note.focus();
}

async function saveAgentEvidence(provider, list, fields) {
  const text = fields.note.value.trim();
  const sourceValue = fields.sourceName.value.trim();
  if (text === "" || sourceValue === "") {
    setIntelligenceStatus("Artifact text and source name are required.", "error");
    return;
  }
  try {
    await intelligenceRequest(`/api/intelligence/providers/${encodeURIComponent(provider.id)}/agent-evidence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent: fields.agent.value.trim() || "Studio agent",
        model: fields.model.value.trim() || null,
        runRef: fields.runRef.value.trim() || null,
        note: text,
        source: { kind: "manual", name: sourceValue, url: null },
      }),
    });
    fields.note.value = "";
    setIntelligenceStatus("Agent artifact saved as AI interpretation with source attribution.", "ok");
    await refreshIntelligenceAgentEvidence(provider.id, list);
  } catch (error) {
    setIntelligenceStatus(error.message, "error");
  }
}

function buildAgentEvidenceCapture(provider, list) {
  const block = document.createElement("div");
  block.className = "intelligence-capture";
  block.appendChild(intelligenceElement("h5", "intelligence-section-title", "Capture agent-run artifact"));
  block.appendChild(intelligenceElement("p", "intelligence-source-line", "Agent output is AI interpretation, not confirmed fact. Never paste secret values."));
  const fields = buildAgentEvidenceFields();

  const fromRun = document.createElement("button");
  fromRun.type = "button";
  fromRun.className = "btn-secondary intelligence-mini-btn";
  fromRun.textContent = "Use last agent output";
  fromRun.title = "Fill the note from the last agent run's output window";
  fromRun.addEventListener("click", () => fillNoteFromLastAgentRun(fields.note));

  const save = document.createElement("button");
  save.type = "button";
  save.className = "btn-primary intelligence-mini-btn";
  save.textContent = "Save as AI evidence";
  save.addEventListener("click", () => { void saveAgentEvidence(provider, list, fields); });

  block.append(fields.note, fields.agent, fields.model, fields.runRef, fields.sourceName, fromRun, save);
  return block;
}

function renderIntelligenceAgentEvidence(provider) {
  const section = document.createElement("section");
  section.className = "intelligence-agent-evidence";
  section.appendChild(intelligenceElement("h4", "intelligence-section-title", "Agent-run artifacts"));
  const list = document.createElement("div");
  list.className = "intelligence-agent-evidence-list";
  list.appendChild(intelligenceElement("p", "intelligence-source-line", "Loading..."));
  section.appendChild(list);
  section.appendChild(buildAgentEvidenceCapture(provider, list));
  intelligenceDetail.appendChild(section);
  void refreshIntelligenceAgentEvidence(provider.id, list);
}
