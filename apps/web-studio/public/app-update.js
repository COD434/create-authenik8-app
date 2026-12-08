// Auto-update banner (ADR-0011). The server offers updates only in installed
// Windows builds: everywhere else /api/update/status answers installed:false
// and this script stays silent. Copy stays direct: what is ready, what one
// click does, what went wrong.

const updateBanner = document.getElementById("update-banner");
const updateBannerText = document.getElementById("update-banner-text");
const updateRunBtn = document.getElementById("update-run");
const updateRetryBtn = document.getElementById("update-retry");
const updateDismissBtn = document.getElementById("update-dismiss");

const UPDATE_DISMISS_KEY = "authenik8.update.dismissed";
const UPDATE_PING_INTERVAL_MS = 2000;
const UPDATE_PING_LIMIT = 90;

let updateLatestVersion = "";
let updateRetryMode = "retry";
let updatePingCount = 0;

function updateElementsReady() {
  return updateBanner !== null && updateBannerText !== null && updateRunBtn !== null
    && updateRetryBtn !== null && updateDismissBtn !== null;
}

function setUpdateActions(actions) {
  updateRunBtn.hidden = !actions.includes("run");
  updateRetryBtn.hidden = !(actions.includes("retry") || actions.includes("refresh"));
  updateDismissBtn.hidden = !actions.includes("dismiss");
  updateRetryMode = actions.includes("refresh") ? "refresh" : "retry";
  updateRetryBtn.textContent = updateRetryMode === "refresh" ? "Refresh page" : "Try again";
}

function showUpdateBanner(text, actions) {
  updateBannerText.textContent = text;
  setUpdateActions(actions);
  updateBanner.hidden = false;
}

function hideUpdateBanner() {
  updateBanner.hidden = true;
}

async function checkForUpdate() {
  let status;
  try {
    const response = await fetch("/api/update/status", { headers: { accept: "application/json" } });
    if (!response.ok) return;
    status = await response.json();
  } catch {
    // No connection, no update news: the next page load checks again.
    return;
  }
  if (!status.installed || !status.checked || !status.updateAvailable) return;
  // "Later" remembers the version, so the same release never nags twice.
  if (window.localStorage.getItem(UPDATE_DISMISS_KEY) === status.latest) return;
  updateLatestVersion = status.latest;
  showUpdateBanner(`Version ${status.latest} is ready to install.`, ["run", "dismiss"]);
}

// After apply answers, the server exits and the installer runs. Poll the
// cheap ping route and reload the moment Studio is back on this port.
function startUpdateReconnect() {
  updatePingCount = 0;
  const tick = async () => {
    updatePingCount += 1;
    try {
      const response = await fetch("/api/update/ping", { cache: "no-store" });
      if (response.ok) {
        window.location.reload();
        return;
      }
    } catch {
      // Studio is down while the installer runs; that is expected here.
    }
    if (updatePingCount >= UPDATE_PING_LIMIT) {
      showUpdateBanner("Studio is still restarting. Refresh this page to reconnect.", ["refresh"]);
      return;
    }
    window.setTimeout(tick, UPDATE_PING_INTERVAL_MS);
  };
  window.setTimeout(tick, UPDATE_PING_INTERVAL_MS);
}

async function runUpdate() {
  updateRunBtn.disabled = true;
  updateRetryBtn.disabled = true;
  try {
    showUpdateBanner(`Downloading version ${updateLatestVersion}...`, []);
    const download = await fetch("/api/update/download", { method: "POST" });
    const downloadBody = await download.json().catch(() => ({}));
    if (!download.ok) throw new Error(downloadBody.error || "The download failed.");
    showUpdateBanner("Verifying the download...", []);
    const apply = await fetch("/api/update/apply", { method: "POST" });
    const applyBody = await apply.json().catch(() => ({}));
    if (!apply.ok) throw new Error(applyBody.error || "The update could not start.");
    showUpdateBanner("Installing the update. Studio will restart.", []);
    startUpdateReconnect();
  } catch (error) {
    showUpdateBanner(error.message || "The update failed.", ["retry", "dismiss"]);
    updateRunBtn.disabled = false;
    updateRetryBtn.disabled = false;
  }
}

if (updateElementsReady()) {
  updateRunBtn.addEventListener("click", () => { void runUpdate(); });
  updateRetryBtn.addEventListener("click", () => {
    if (updateRetryMode === "refresh") {
      window.location.reload();
      return;
    }
    void runUpdate();
  });
  updateDismissBtn.addEventListener("click", () => {
    window.localStorage.setItem(UPDATE_DISMISS_KEY, updateLatestVersion);
    hideUpdateBanner();
  });
  void checkForUpdate();
}
