import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { z } from "zod";

/**
 * Auto-update core (ADR-0011): one place owns where releases come from, what
 * a version means, and what counts as a verified download. The routes in
 * `routes/update.ts` are the only HTTP surface; nothing here runs on a
 * request by itself.
 *
 * Trust boundary: `lookupRelease` may only ever produce `https:` URLs on
 * `github.com`, and `verifyFileSha256` is the gate that must pass before the
 * installer is executed.
 */

/** The repository whose GitHub Releases carry the Windows installer. */
export const UPDATE_REPO = "COD434/create-authenik8-app";
export const UPDATE_SETUP_ASSET = "Authenik8-Studio-Setup.exe";
export const UPDATE_CHECKSUM_ASSET = `${UPDATE_SETUP_ASSET}.sha256`;
/** Written by the packaging script; pointed at by the installed launcher. */
export const UPDATE_MANIFEST_FILE = "update.json";
/** Staged next to launcher.vbs; run detached by the apply route. */
export const UPDATE_HELPER_FILE = "apply-update.ps1";

/** Downloads land in the OS temp dir, never in a user workspace. */
export const UPDATE_DOWNLOAD_DIR = path.join(tmpdir(), "authenik8-studio-update");

export const UPDATE_RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const REQUEST_USER_AGENT = "Authenik8-Studio";
const VERSION_LIKE = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?$/;

/** Versions are compared as numeric tuples; a `v` prefix is decoration. */
export function normalizeVersion(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("v") || trimmed.startsWith("V") ? trimmed.slice(1) : trimmed;
}

function versionTuple(raw: string): { core: number[]; prerelease: string | null } | null {
  const normalized = normalizeVersion(raw);
  if (!VERSION_LIKE.test(normalized)) return null;
  const [head, ...rest] = normalized.split("-");
  if (head === undefined) return null;
  const core = head.split(".").map((part) => Number(part));
  if (core.some((part) => !Number.isInteger(part))) return null;
  return { core, prerelease: rest.length > 0 ? rest.join("-") : null };
}

/**
 * Compare two versions: negative when `a` is older, 0 when equal, positive
 * when newer. Missing tuple positions count as 0 (`1.2` equals `1.2.0`), and
 * a prerelease sorts before its release (`1.2.3-rc.1` < `1.2.3`).
 */
export function compareVersions(a: string, b: string): number {
  const left = versionTuple(a);
  const right = versionTuple(b);
  if (left === null || right === null) return Number.NaN;
  const length = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < length; index++) {
    const diff = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  return left.prerelease < right.prerelease ? -1 : 1;
}

/** True when `candidate` is a strictly newer version than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const diff = compareVersions(candidate, current);
  return Number.isFinite(diff) && diff > 0;
}

/** First 64-hex token of a `<hash>  <filename>` checksum file, else null. */
export function parseChecksumFile(text: string): string | null {
  const match = /^\s*([0-9a-fA-F]{64})\b/.exec(text);
  return match?.[1]?.toLowerCase() ?? null;
}

/** Streaming SHA-256 so a ~100 MB installer never sits fully in memory. */
export async function fileSha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

/** Compare a file against an expected hex digest, case-insensitively. */
export async function verifyFileSha256(filePath: string, expectedHex: string): Promise<boolean> {
  const actual = await fileSha256(filePath);
  return actual === expectedHex.toLowerCase();
}

/** The `update.json` the packaging script stages into the installed build. */
export function updateManifestJson(rawVersion: string): string {
  return `${JSON.stringify({
    version: normalizeVersion(rawVersion),
    repo: UPDATE_REPO,
    setupAsset: UPDATE_SETUP_ASSET,
  }, null, 2)}\n`;
}

const manifestSchema = z.object({
  version: z.string().regex(VERSION_LIKE, "Not a version"),
});

/**
 * Read and parse the installed build's manifest. A missing or malformed file
 * means "not an installed build": updates stay off rather than guess a
 * version (deny by default).
 */
export async function readUpdateManifest(manifestPath: string): Promise<{ version: string } | null> {
  try {
    const text = await readFile(manifestPath, "utf8");
    const parsed = manifestSchema.safeParse(JSON.parse(text));
    return parsed.success ? { version: parsed.data.version } : null;
  } catch {
    return null;
  }
}

const releaseAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
});
const releaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(releaseAssetSchema),
});

export type ReleaseAssets = {
  latest: string;
  setupUrl: string;
  checksumUrl: string;
};

export type ReleaseLookup =
  | { ok: true; assets: ReleaseAssets }
  | { ok: false; kind: "network" | "shape" | "assets"; message: string };

/** Download URLs are accepted only from the GitHub API, over https, on github.com. */
function releaseAssetUrl(assets: z.infer<typeof releaseAssetSchema>[], name: string): string | null {
  const asset = assets.find((candidate) => candidate.name === name);
  if (asset === undefined) return null;
  let url: URL;
  try {
    url = new URL(asset.browser_download_url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  return url.href;
}

/** Ask GitHub for the latest release and resolve the two assets we publish. */
export async function lookupRelease(fetchImpl: typeof fetch): Promise<ReleaseLookup> {
  const networkFailure: ReleaseLookup = {
    ok: false,
    kind: "network",
    message: "Could not check for updates right now.",
  };
  let response: Response;
  try {
    response = await fetchImpl(UPDATE_RELEASE_API, {
      headers: { accept: "application/vnd.github+json", "user-agent": REQUEST_USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return networkFailure;
  }
  if (!response.ok) return networkFailure;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, kind: "shape", message: "The update service sent an unexpected response." };
  }
  const release = releaseSchema.safeParse(payload);
  if (!release.success) {
    return { ok: false, kind: "shape", message: "The update service sent an unexpected response." };
  }
  const latest = normalizeVersion(release.data.tag_name);
  if (!VERSION_LIKE.test(latest)) {
    return { ok: false, kind: "shape", message: "The update service sent an unexpected response." };
  }
  const setupUrl = releaseAssetUrl(release.data.assets, UPDATE_SETUP_ASSET);
  const checksumUrl = releaseAssetUrl(release.data.assets, UPDATE_CHECKSUM_ASSET);
  if (setupUrl === null || checksumUrl === null) {
    return { ok: false, kind: "assets", message: "The latest release has no installer yet." };
  }
  return { ok: true, assets: { latest, setupUrl, checksumUrl } };
}

/** Stream one release asset to disk; the caller decides whether to keep it. */
export async function downloadReleaseFile(fetchImpl: typeof fetch, url: string, destination: string): Promise<void> {
  const response = await fetchImpl(url, {
    headers: { "user-agent": REQUEST_USER_AGENT },
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok || response.body === null) {
    throw new Error(`Download failed with status ${response.status}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
}

/** Directory that holds the verified installer between download and apply. */
export async function prepareUpdateDownloadDir(): Promise<string> {
  await mkdir(UPDATE_DOWNLOAD_DIR, { recursive: true });
  return UPDATE_DOWNLOAD_DIR;
}

/** Remove a partial download; a failed cleanup must not mask the real error. */
export async function discardPartialDownload(...paths: string[]): Promise<void> {
  await Promise.all(paths.map((entry) => rm(entry, { force: true }).catch(() => undefined)));
}

/** Move a verified file into its final name (same directory, so it is atomic). */
export async function promoteVerifiedFile(partPath: string, finalPath: string): Promise<void> {
  await rename(partPath, finalPath);
}
