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

/** Design-time readiness facts shared by the audit view and the JSON export. */
function computeDeploymentReadiness(recipe, events) {
  const approval = events.find((e) => e.toState === "APPROVED" && e.evidence);
  const refs = Array.isArray(recipe.credentialRefs) ? recipe.credentialRefs : [];
  const perms = Array.isArray(recipe.permissionManifest) ? recipe.permissionManifest : [];
  return {
    lifecycleState: recipe.lifecycleState || "DRAFT",
    approvalEvidence: approval ? { at: approval.createdAt, evidence: approval.evidence } : null,
    requiredEnvVars: refs.filter((r) => r.required && r.envVar).map((r) => r.envVar),
    unboundRequiredRefs: refs.filter((r) => r.required && r.bindingStatus === "unbound").map((r) => r.name),
    explicitAuthorizationPermissions: perms.filter((p) => p.requiresExplicitAuthorization).map((p) => `${p.system}:${p.action}`),
    remoteExecutionEnabled: false,
    secretsIncluded: false,
  };
}

function appendDeploymentReadiness(container, recipe, events) {
  const readiness = computeDeploymentReadiness(recipe, events);
  const lines = [
    "Deployment readiness (design-time):",
    `Lifecycle: ${readiness.lifecycleState} (ACTIVE/MONITORING gated)`,
    readiness.approvalEvidence ? `Approval evidence: ${readiness.approvalEvidence.evidence} (${readiness.approvalEvidence.at})` : "Approval evidence: none",
    `Required env vars (names only): ${readiness.requiredEnvVars.join(", ") || "none"}`,
    `Unbound required refs: ${readiness.unboundRequiredRefs.join(", ") || "none"}`,
    `Explicit-authorization permissions: ${readiness.explicitAuthorizationPermissions.join(", ") || "none"}`,
    "Secrets included: no (names only)",
    "Remote execution enabled: no (trust-boundary approval required)",
  ];
  for (const line of lines) container.appendChild(intelligenceElement("p", "intelligence-source-line", line));
}

async function toggleRecipeAuditLog(recipe, container, button) {
  if (!container.hidden) { container.hidden = true; button.textContent = "Audit log"; return; }
  button.textContent = "Loading...";
  try {
    const body = await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(recipe.id)}/lifecycle`);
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
    appendDeploymentReadiness(container, recipe, events);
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
    const body = await intelligenceRequest(`/api/intelligence/automations/${encodeURIComponent(recipe.id)}/lifecycle`); const events = Array.isArray(body.events) ? body.events : [];
    const la = events.find((e) => e.toState === "APPROVED" && e.evidence);
    const refs = Array.isArray(recipe.credentialRefs) ? recipe.credentialRefs : [];
    const perms = Array.isArray(recipe.permissionManifest) ? recipe.permissionManifest : [];
    const deploymentReadiness = computeDeploymentReadiness(recipe, events);
    const report = { exportedAt: new Date().toISOString(), recipe: { id: recipe.id, name: recipe.name, version: recipe.version, lifecycleState: recipe.lifecycleState, verificationStatus: recipe.verificationStatus }, readiness: recipeReadinessCues(recipe), deploymentReadiness, permissionAuthorizationNote: "Permissions marked [auth] requireExplicitAuthorization=true: obtain explicit user authorization before any external or destructive action (no runtime enforcement).", latestApproval: la ? { at: la.createdAt, evidence: la.evidence, source: la.source?.name ?? null, note: la.note ?? null } : null, credentialRefs: refs, permissionManifest: perms, events, note: "Design-time audit export. No secret values. No runtime execution enabled." };
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" })); a.download = `automation-audit-${recipe.id}.json`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href); setIntelligenceStatus("Automation audit exported.", "ok");
  } catch (error) { setIntelligenceStatus(error.message, "error"); }
}

function buildRecipeReadinessChecklist(recipe) {
  const refs = Array.isArray(recipe.credentialRefs) ? recipe.credentialRefs : [];
  const perms = Array.isArray(recipe.permissionManifest) ? recipe.permissionManifest : [];
  const details = document.createElement("details");
  details.className = "intelligence-audit-log";
  const summary = document.createElement("summary");
  summary.className = "intelligence-source-line";
  summary.textContent = "Readiness checklist (design-time)";
  details.appendChild(summary);
  const items = [
    `Lifecycle: ${recipe.lifecycleState || "DRAFT"} (ACTIVE/MONITORING gated)`,
    `Required env refs: ${refs.filter((r) => r.required && r.envVar).map((r) => r.envVar).join(", ") || "none"}`,
    `Unbound required refs: ${refs.filter((r) => r.required && r.bindingStatus === "unbound").map((r) => r.name).join(", ") || "none"}`,
    `Explicit-auth permissions: ${perms.filter((p) => p.requiresExplicitAuthorization).map((p) => `${p.system}:${p.action}`).join(", ") || "none"}`,
    "Secrets included: no (refs/names only)",
    "Remote execution enabled: no",
  ];
  for (const item of items) details.appendChild(intelligenceElement("p", "intelligence-source-line", item));
  return details;
}

function buildRecipeFacts(recipe) {
  const facts = [];
  if (recipe.description) facts.push(intelligenceElement("p", "intelligence-desc", recipe.description));
  if (recipe.businessProblem) facts.push(intelligenceElement("p", "intelligence-source-line", `Problem: ${recipe.businessProblem}`));
  const meta = [];
  if (recipe.technicalComplexity) meta.push(`Complexity: ${recipe.technicalComplexity}`);
  if (recipe.estimatedOperatingCost) meta.push(`Cost: ${recipe.estimatedOperatingCost}`);
  if (recipe.creatorPublisher) meta.push(`Publisher: ${recipe.creatorPublisher}`);
  if (meta.length > 0) facts.push(intelligenceElement("p", "intelligence-source-line", meta.join(" · ")));
  if (Array.isArray(recipe.requiredIntegrations) && recipe.requiredIntegrations.length > 0) {
    facts.push(intelligenceElement("p", "intelligence-source-line", `Integrations: ${recipe.requiredIntegrations.join(", ")}`));
  }
  if (Array.isArray(recipe.requiredAiModels) && recipe.requiredAiModels.length > 0) {
    facts.push(intelligenceElement("p", "intelligence-source-line", `AI models: ${recipe.requiredAiModels.join(", ")}`));
  }
  if (Array.isArray(recipe.credentialRefs) && recipe.credentialRefs.length > 0) {
    const refs = recipe.credentialRefs.map((r) => {
      const binding = r.bindingStatus && r.bindingStatus !== "unbound" ? ` [${r.bindingStatus}]` : " [unbound]";
      return `${r.name}${r.envVar ? ` (${r.envVar})` : ""}${r.required ? " *" : ""}${binding}`;
    }).join(", ");
    facts.push(intelligenceElement("p", "intelligence-source-line", `Credential refs (design-time, no secrets): ${refs}`));
  }
  if (Array.isArray(recipe.permissionManifest) && recipe.permissionManifest.length > 0) {
    const perms = recipe.permissionManifest.map((p) => `${p.system}:${p.action}${p.requiresExplicitAuthorization ? " [auth]" : ""}`).join(", ");
    facts.push(intelligenceElement("p", "intelligence-source-line", `Permissions: ${perms}`));
  }
  if (Array.isArray(recipe.tags) && recipe.tags.length > 0) {
    facts.push(intelligenceElement("p", "intelligence-source-line", `Tags: ${recipe.tags.join(", ")}`));
  }
  const readinessCues = recipeReadinessCues(recipe);
  if (readinessCues.length > 0) facts.push(intelligenceElement("p", "intelligence-source-line", `Readiness: ${readinessCues.join("; ")}. No runtime execution enabled.`));
  facts.push(buildRecipeReadinessChecklist(recipe));
  facts.push(intelligenceElement("p", "intelligence-source-line", `Source: ${recipe.source.name}`));
  return facts;
}

function buildRecipeActions(recipe, auditLog) {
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
  auditBtn.addEventListener("click", () => { void toggleRecipeAuditLog(recipe, auditLog, auditBtn); });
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
  return actions;
}

function buildRecipeCard(recipe) {
  const card = document.createElement("div");
  card.className = "intelligence-recipe";
  const head = document.createElement("div");
  head.className = "intelligence-service-head";
  head.appendChild(intelligenceElement("span", "intelligence-service-name", recipe.name));
  const chip = document.createElement("span");
  chip.className = "intelligence-chip";
  chip.textContent = `${recipe.verificationStatus || "draft"} · v${recipe.version || "1.0.0"} · ${recipe.lifecycleState || "DRAFT"}`;
  head.appendChild(chip);
  card.appendChild(head);

  for (const fact of buildRecipeFacts(recipe)) card.appendChild(fact);
  card.appendChild(buildRecipeLifecycleRow(recipe));

  const auditLog = document.createElement("div");
  auditLog.className = "intelligence-audit-log";
  auditLog.hidden = true;

  card.appendChild(buildRecipeActions(recipe, auditLog));
  card.appendChild(auditLog);
  return card;
}

function renderIntelligenceRecipes(recipes) {
  intelligenceRecipes.textContent = "";
  if (!Array.isArray(recipes) || recipes.length === 0) {
    intelligenceRecipes.appendChild(intelligenceElement("p", "intelligence-empty", "No automation recipes yet. Save one to reuse a prompt."));
    return;
  }
  for (const recipe of recipes) intelligenceRecipes.appendChild(buildRecipeCard(recipe));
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

intelligenceBtn.addEventListener("click", () => openIntelligence(intelligenceBtn, "builder"));
if (intelligenceBusinessBtn) intelligenceBusinessBtn.addEventListener("click", () => openIntelligence(intelligenceBusinessBtn, "business"));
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
