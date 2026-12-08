import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";

import { sendJson } from "../http.js";
import { shutdownStudio } from "../shutdown.js";
import type { RouteContext } from "../studio-types.js";
import {
  discardPartialDownload,
  downloadReleaseFile,
  isNewerVersion,
  lookupRelease,
  parseChecksumFile,
  prepareUpdateDownloadDir,
  promoteVerifiedFile,
  readUpdateManifest,
  UPDATE_CHECKSUM_ASSET,
  UPDATE_HELPER_FILE,
  UPDATE_SETUP_ASSET,
  verifyFileSha256,
} from "../update.js";

/**
 * Auto-update routes (ADR-0011), installed Windows builds only.
 *
 * Every route first requires `deps.updateManifestPath` (exported by the
 * installed launcher) and a readable manifest; without both they answer that
 * updates are unavailable, so dev and npm runs expose no update surface at
 * all. The local-mutation guard in `handle()` already covers the POSTs.
 */

const NOT_INSTALLED = { error: "Updates are available only in the installed Windows build." };

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Launch the staged `apply-update.ps1` detached. The helper waits for this
 * process to exit (so no installed file stays locked), runs the verified
 * installer silently, and relaunches the launcher. Argument array only: no
 * shell ever interprets these paths.
 */
export function spawnUpdateHelperDetached(command: string, args: string[]): void {
  spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

/** The exact PowerShell invocation the helper script declares as parameters. */
export function buildUpdateHelperCommand(helperPath: string, installerPath: string, studioPid: number): { command: string; args: string[] } {
  return {
    command: "powershell.exe",
    args: [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      helperPath,
      "-Installer",
      installerPath,
      "-StudioPid",
      String(studioPid),
    ],
  };
}

async function handleStatus(ctx: RouteContext): Promise<void> {
  const { res, deps } = ctx;
  const manifestPath = deps.updateManifestPath;
  if (manifestPath === undefined) {
    sendJson(res, 200, { installed: false, updateAvailable: false });
    return;
  }
  const manifest = await readUpdateManifest(manifestPath);
  if (manifest === null) {
    sendJson(res, 200, { installed: false, updateAvailable: false });
    return;
  }
  const fetchImpl = deps.integrationFetch ?? fetch;
  const lookup = await lookupRelease(fetchImpl);
  if (!lookup.ok) {
    if (lookup.kind === "assets") {
      // A release tag can exist before its artifacts finish uploading; that
      // is "nothing to install yet", not an error the user should see.
      sendJson(res, 200, { installed: true, current: manifest.version, checked: true, updateAvailable: false });
      return;
    }
    sendJson(res, 200, {
      installed: true,
      current: manifest.version,
      checked: false,
      updateAvailable: false,
      error: lookup.message,
    });
    return;
  }
  sendJson(res, 200, {
    installed: true,
    current: manifest.version,
    latest: lookup.assets.latest,
    checked: true,
    updateAvailable: isNewerVersion(lookup.assets.latest, manifest.version),
  });
}

async function handleDownload(ctx: RouteContext): Promise<void> {
  const { res, deps } = ctx;
  const manifestPath = deps.updateManifestPath;
  if (manifestPath === undefined || await readUpdateManifest(manifestPath) === null) {
    sendJson(res, 409, NOT_INSTALLED);
    return;
  }
  const fetchImpl = deps.integrationFetch ?? fetch;
  const lookup = await lookupRelease(fetchImpl);
  if (!lookup.ok) {
    const status = lookup.kind === "assets" ? 404 : 502;
    sendJson(res, status, { error: lookup.message });
    return;
  }

  const directory = await prepareUpdateDownloadDir();
  const installerPart = path.join(directory, `${UPDATE_SETUP_ASSET}.part`);
  const checksumPart = path.join(directory, `${UPDATE_CHECKSUM_ASSET}.part`);
  const installerPath = path.join(directory, UPDATE_SETUP_ASSET);
  const checksumPath = path.join(directory, UPDATE_CHECKSUM_ASSET);

  try {
    // Checksum first: a release whose checksum cannot be parsed must never
    // reach the byte-for-byte comparison, let alone the apply route.
    await downloadReleaseFile(fetchImpl, lookup.assets.checksumUrl, checksumPart);
    const expected = parseChecksumFile(await readFile(checksumPart, "utf8"));
    if (expected === null) {
      await discardPartialDownload(installerPart, checksumPart);
      sendJson(res, 502, { error: "The published checksum could not be read." });
      return;
    }
    await downloadReleaseFile(fetchImpl, lookup.assets.setupUrl, installerPart);
    if (!await verifyFileSha256(installerPart, expected)) {
      await discardPartialDownload(installerPart, checksumPart);
      sendJson(res, 422, { error: "The download did not match the published checksum." });
      return;
    }
    // Only verified bytes are promoted, so apply always sees a complete pair.
    await promoteVerifiedFile(installerPart, installerPath);
    await promoteVerifiedFile(checksumPart, checksumPath);
    sendJson(res, 200, { ok: true, latest: lookup.assets.latest });
  } catch {
    // A fixed message: network failures must not echo URLs or stack text
    // into the UI. The partial files are gone either way.
    await discardPartialDownload(installerPart, checksumPart);
    sendJson(res, 502, { error: "Could not download the update. Check your connection and try again." });
  }
}

async function handleApply(ctx: RouteContext): Promise<void> {
  const { res, deps, runner } = ctx;
  const manifestPath = deps.updateManifestPath;
  if (manifestPath === undefined || await readUpdateManifest(manifestPath) === null) {
    sendJson(res, 409, NOT_INSTALLED);
    return;
  }
  if (runner.isRunning() || ctx.session.chatBusy || ctx.session.agentBusy) {
    sendJson(res, 409, { error: "Studio is busy. Finish or stop the current work before updating." });
    return;
  }
  const spawnHelper = deps.spawnUpdateHelper;
  if (spawnHelper === undefined) {
    sendJson(res, 409, { error: "This build cannot install updates." });
    return;
  }

  const updateDirectory = await prepareUpdateDownloadDir();
  const installedInstaller = path.join(updateDirectory, UPDATE_SETUP_ASSET);
  const installedChecksum = path.join(updateDirectory, UPDATE_CHECKSUM_ASSET);
  const helperPath = path.join(path.dirname(manifestPath), UPDATE_HELPER_FILE);

  if (!await pathExists(installedInstaller)) {
    sendJson(res, 409, { error: "The update has not been downloaded yet." });
    return;
  }
  const expected = await pathExists(installedChecksum)
    ? parseChecksumFile(await readFile(installedChecksum, "utf8"))
    : null;
  if (expected === null || !await verifyFileSha256(installedInstaller, expected)) {
    sendJson(res, 422, { error: "The downloaded update did not pass verification. Download it again." });
    return;
  }
  if (!await pathExists(helperPath)) {
    sendJson(res, 409, { error: "The update helper is missing from this installation." });
    return;
  }

  sendJson(res, 200, { ok: true, restarting: true });
  const { command, args } = buildUpdateHelperCommand(helperPath, installedInstaller, process.pid);
  spawnHelper(command, args);
  shutdownStudio(ctx);
}

export async function handleUpdateRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url } = ctx;
  if (url.pathname === "/api/update/status") {
    if (req.method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }); return true; }
    await handleStatus(ctx);
    return true;
  }
  if (url.pathname === "/api/update/ping") {
    if (req.method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }); return true; }
    sendJson(res, 200, { ok: true });
    return true;
  }
  if (url.pathname === "/api/update/download") {
    if (req.method !== "POST") { sendJson(res, 405, { error: "Method not allowed" }); return true; }
    await handleDownload(ctx);
    return true;
  }
  if (url.pathname === "/api/update/apply") {
    if (req.method !== "POST") { sendJson(res, 405, { error: "Method not allowed" }); return true; }
    await handleApply(ctx);
    return true;
  }
  return false;
}
