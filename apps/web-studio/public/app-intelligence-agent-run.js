// Market Intelligence agent run: the research/classification/report agent,
// started from a provider record and streamed over the same SSE contract as
// Build with agent (profile "market-intelligence"). The brief is prefilled
// from the captured record, so the run reasons only over sourced evidence.
// Agent output is untrusted third-party text: rendered as plain text only,
// capped like the build modal, and remembered so the artifact form can cite
// it as AI interpretation rather than as observed fact.

const INTELLIGENCE_AGENT_MAX_LINES = 300;

let intelligenceAgentRunning = false;

// Plain text, capped at the last 300 lines with an ellipsis marker when
// older lines are trimmed away.
function intelligenceAgentAppendLine(pre, line) {
  const lines = pre.textContent === "" ? [] : pre.textContent.split("\n");
  lines.push(line);
  const trimmed = lines.slice(-INTELLIGENCE_AGENT_MAX_LINES);
  pre.textContent = (lines.length > INTELLIGENCE_AGENT_MAX_LINES ? "…\n" : "") + trimmed.join("\n");
  pre.scrollTop = pre.scrollHeight;
}

function intelligenceAgentDoneMessage(doneEvent) {
  if (doneEvent.ok) {
    return `Agent finished in ${(doneEvent.durationMs / 1000).toFixed(0)}s. Use "Use last agent output" below to cite it as AI interpretation.`;
  }
  if (doneEvent.errorCode === "runtime_missing") {
    return "Agent failed: no spawnable opencode CLI found. Install it with `npm install -g @opencode/cli` (or set OPENCODE_PATH), then reload this page.";
  }
  return typeof doneEvent.errorMessage === "string" && doneEvent.errorMessage.length > 0
    ? doneEvent.errorMessage
    : `Agent failed: ${doneEvent.errorCode ?? "unknown"}. Output below.`;
}

/** Read the agent SSE stream into the output element; returns the done event. */
async function streamIntelligenceAgentRun(res, output) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let doneEvent = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of rawEvent.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const payload = JSON.parse(line.slice(6));
        if (payload.agent?.phase === "done") doneEvent = payload.agent;
        // Agent output is untrusted data: appended as plain text only.
        if (payload.agent?.outputTail) output.textContent += payload.agent.outputTail;
        if (payload.agent?.errorTail) output.textContent += payload.agent.errorTail;
        if (payload.agentEvent !== undefined) {
          const text = JSON.stringify(payload.agentEvent.data) ?? "";
          intelligenceAgentAppendLine(output, text.length > 2000 ? `${text.slice(0, 2000)}…` : text);
        }
      }
    }
  }
  return doneEvent;
}

async function runMarketIntelligenceAgent(provider, fields) {
  const brief = fields.brief.value.trim();
  if (intelligenceAgentRunning) return;
  if (brief === "") {
    setIntelligenceStatus("The agent brief is empty.", "error");
    return;
  }
  const key = keyInput.value.trim();

  intelligenceAgentRunning = true;
  fields.runBtn.disabled = true;
  fields.status.textContent = key
    ? "Agent running, this can take minutes…"
    : "Agent running with OpenCode's stored credentials, this can take minutes…";
  fields.output.textContent = "";
  setIntelligenceStatus("Market Intelligence agent running.", "pending");

  try {
    // A key is optional: without one the run rides on OpenCode's stored
    // provider logins, so the OpenRouter catalog model ids do not apply and
    // the model is left out for OpenCode to resolve itself.
    const model = modelSelect.value?.trim() || undefined;
    const headers = { "content-type": "application/json" };
    if (key) headers["X-OpenRouter-Key"] = key;
    const res = await fetch("/api/agent", {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: brief, profile: "market-intelligence", ...(key && model ? { model } : {}) }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const message = body !== null && typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
      throw new Error(message);
    }

    const doneEvent = await streamIntelligenceAgentRun(res, fields.output);
    if (doneEvent === null) throw new Error("The agent stream ended without a result.");
    fields.status.textContent = intelligenceAgentDoneMessage(doneEvent);
    setIntelligenceStatus(
      doneEvent.ok ? "Market Intelligence agent finished." : "Market Intelligence agent failed.",
      doneEvent.ok ? "ok" : "error",
    );
    if (doneEvent.ok) {
      rememberAgentRunOutput(provider.id, fields.output.textContent);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "agent run failed";
    fields.status.textContent = `Agent error: ${message}`;
    setIntelligenceStatus(message, "error");
  } finally {
    intelligenceAgentRunning = false;
    fields.runBtn.disabled = false;
  }
}

function renderIntelligenceAgentRun(provider) {
  const section = document.createElement("section");
  section.className = "intelligence-agent-run";
  section.id = "intelligence-agent-run";
  section.appendChild(intelligenceElement("h4", "intelligence-section-title", "Market Intelligence agent"));
  section.appendChild(intelligenceElement(
    "p",
    "intelligence-source-line",
    "Research, classification, and reporting only. Runs in the Studio sandbox with auto-approval, like Build with agent. Everything it prints is AI interpretation, not confirmed fact.",
  ));

  const brief = document.createElement("textarea");
  brief.rows = 6;
  brief.className = "intelligence-ai-input";
  brief.id = "intelligence-agent-brief";
  brief.setAttribute("aria-label", "Market Intelligence agent brief");
  brief.value = buildMarketIntelligenceAgentPrompt(provider);

  const runBtn = document.createElement("button");
  runBtn.type = "button";
  runBtn.className = "btn-primary intelligence-mini-btn";
  runBtn.textContent = "Run agent";
  runBtn.title = "Run the research/classification/report agent for this record";
  runBtn.disabled = intelligenceAgentRunning;

  const status = intelligenceElement("p", "intelligence-source-line", "");
  const output = document.createElement("pre");
  output.className = "intelligence-agent-output";
  output.setAttribute("aria-label", "Market Intelligence agent output");

  runBtn.addEventListener("click", () => {
    void runMarketIntelligenceAgent(provider, { brief, runBtn, status, output });
  });

  section.append(brief, runBtn, status, output);
  const previousRun = agentRunOutputFor(provider.id);
  if (previousRun !== "") {
    output.textContent = previousRun;
    status.textContent = `Finished output from the last run. Use "Use last agent output" below to cite it as AI interpretation.`;
  }
  intelligenceDetail.appendChild(section);
}

function focusIntelligenceAgentRun() {
  const section = document.getElementById("intelligence-agent-run");
  if (!section) return;
  if (typeof section.scrollIntoView === "function") section.scrollIntoView({ block: "nearest" });
  const brief = document.getElementById("intelligence-agent-brief");
  if (brief && typeof brief.focus === "function") brief.focus();
}
