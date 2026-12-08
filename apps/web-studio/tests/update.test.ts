import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentRuntime } from "@authenik8/agent-adapter";

import { createWebStudioServer, type WebStudioDeps } from "../src/server.js";
import { buildUpdateHelperCommand } from "../src/routes/update.js";
import {
  compareVersions,
  downloadReleaseFile,
  isNewerVersion,
  lookupRelease,
  parseChecksumFile,
  readUpdateManifest,
  UPDATE_CHECKSUM_ASSET,
  UPDATE_DOWNLOAD_DIR,
  UPDATE_HELPER_FILE,
  UPDATE_RELEASE_API,
  UPDATE_SETUP_ASSET,
  updateManifestJson,
  verifyFileSha256,
} from "../src/update.js";

/**
 * Auto-update coverage (ADR-0011): the pure core first (versions, checksums,
 * manifest, release lookup), then the routes over a real local server with
 * fakes at the two injectable boundaries (outbound fetch, helper spawn).
 */

const EXE_BYTES = Buffer.from("fake installer payload for tests");
const EXE_SHA = createHash("sha256").update(EXE_BYTES).digest("hex");
const REPO_DOWNLOAD = "https://github.com/COD434/create-authenik8-app/releases/download/v2.6.0";

const fakeRuntime: AgentRuntime = {
  id: "opencode",
  run: async () => ({
    ok: true,
    runtime: "opencode",
    command: [],
    exitCode: 0,
    timedOut: false,
    durationMs: 0,
    stdout: "",
    stderr: "",
    errorCode: null,
    sessionId: null,
  }),
};

type RouteOptions = {
  manifestPath?: string;
  outbound?: typeof fetch;
  spawnUpdateHelper?: (command: string, args: string[]) => void;
  running?: boolean;
};

function makeDeps(sandboxRoot: string, options: RouteOptions = {}): WebStudioDeps {
  return {
    gatewayFor: () => ({
      listModels: async () => [],
      chatStream: () => (async function* () {})(),
    }),
    sandboxRoot,
    agentRuntime: fakeRuntime,
    createRunner: () => ({
      start: () => true,
      stop: () => {},
      isRunning: () => options.running === true,
    }),
    ...(options.manifestPath !== undefined ? { updateManifestPath: options.manifestPath } : {}),
    ...(options.outbound !== undefined ? { integrationFetch: options.outbound } : {}),
    ...(options.spawnUpdateHelper !== undefined ? { spawnUpdateHelper: options.spawnUpdateHelper } : {}),
  };
}

/** Run one test against its own server; apply-shutdown tests close it early. */
async function withServer(deps: WebStudioDeps, run: (base: string) => Promise<void>): Promise<void> {
  const server = createWebStudioServer(deps);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    try {
      server.closeAllConnections();
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
    } catch {
      // The apply route may already have shut the server down.
    }
  }
}

function releasePayload(tag: string, assets: Array<{ name: string; browser_download_url: string }>): unknown {
  return { tag_name: tag, assets };
}

function goodRelease(): unknown {
  return releasePayload("v2.6.0", [
    { name: UPDATE_SETUP_ASSET, browser_download_url: `${REPO_DOWNLOAD}/${UPDATE_SETUP_ASSET}` },
    { name: UPDATE_CHECKSUM_ASSET, browser_download_url: `${REPO_DOWNLOAD}/${UPDATE_CHECKSUM_ASSET}` },
  ]);
}

/** Fake outbound fetch that routes by URL and records every call. */
function recordingFetch(handler: (url: string) => Response): { outbound: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const outbound: typeof fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    return handler(url);
  };
  return { outbound, urls };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

describe("update versions and checksums", () => {
  it("compares versions as numeric tuples with prerelease ordering", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v2.1.0", "2.1.0")).toBe(0);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("1.2.3-rc.1", "1.2.3")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3-rc.1")).toBeGreaterThan(0);
  });

  it("treats an unparseable version as never newer", () => {
    expect(isNewerVersion("2.6.0", "2.5.13")).toBe(true);
    expect(isNewerVersion("2.5.13", "2.5.13")).toBe(false);
    expect(isNewerVersion("nightly", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0", "nightly")).toBe(false);
  });

  it("parses the published checksum file format and rejects junk", () => {
    expect(parseChecksumFile(`${EXE_SHA}  ${UPDATE_SETUP_ASSET}`)).toBe(EXE_SHA);
    expect(parseChecksumFile(EXE_SHA.toUpperCase())).toBe(EXE_SHA);
    expect(parseChecksumFile("not a checksum")).toBeNull();
    expect(parseChecksumFile(`${EXE_SHA.slice(0, 63)}  file`)).toBeNull();
  });

  it("verifies a file against its SHA-256, case-insensitively", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "a8-update-hash-"));
    try {
      const file = path.join(dir, "payload.bin");
      await writeFile(file, EXE_BYTES);
      expect(await verifyFileSha256(file, EXE_SHA)).toBe(true);
      expect(await verifyFileSha256(file, EXE_SHA.toUpperCase())).toBe(true);
      expect(await verifyFileSha256(file, "0".repeat(64))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("round-trips the installed-build manifest and refuses malformed ones", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "a8-update-manifest-"));
    try {
      const manifestPath = path.join(dir, "update.json");
      await writeFile(manifestPath, updateManifestJson("v2.6.0"));
      expect(await readUpdateManifest(manifestPath)).toEqual({ version: "2.6.0" });

      await writeFile(manifestPath, "{ not json");
      expect(await readUpdateManifest(manifestPath)).toBeNull();

      await writeFile(manifestPath, JSON.stringify({ version: "not a version" }));
      expect(await readUpdateManifest(manifestPath)).toBeNull();

      expect(await readUpdateManifest(path.join(dir, "missing.json"))).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("release lookup", () => {
  it("resolves both assets from the GitHub release and records the API call", async () => {
    const { outbound, urls } = recordingFetch(() => new Response(JSON.stringify(goodRelease()), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const lookup = await lookupRelease(outbound);
    expect(lookup).toEqual({
      ok: true,
      assets: {
        latest: "2.6.0",
        setupUrl: `${REPO_DOWNLOAD}/${UPDATE_SETUP_ASSET}`,
        checksumUrl: `${REPO_DOWNLOAD}/${UPDATE_CHECKSUM_ASSET}`,
      },
    });
    expect(urls).toEqual([UPDATE_RELEASE_API]);
  });

  it("refuses download URLs that are not https on github.com", async () => {
    const evil = releasePayload("v2.6.0", [
      { name: UPDATE_SETUP_ASSET, browser_download_url: "http://evil.example/Setup.exe" },
      { name: UPDATE_CHECKSUM_ASSET, browser_download_url: `${REPO_DOWNLOAD}/${UPDATE_CHECKSUM_ASSET}` },
    ]);
    const { outbound } = recordingFetch(() => new Response(JSON.stringify(evil), { status: 200 }));
    const lookup = await lookupRelease(outbound);
    expect(lookup.ok).toBe(false);
    if (!lookup.ok) expect(lookup.kind).toBe("assets");
  });

  it("reports network, shape, and missing-asset failures distinctly", async () => {
    const offline = recordingFetch(() => { throw new Error("offline"); });
    const offlineLookup = await lookupRelease(offline.outbound);
    expect(offlineLookup).toMatchObject({ ok: false, kind: "network" });

    const rateLimited = recordingFetch(() => new Response("{}", { status: 403 }));
    expect(await lookupRelease(rateLimited.outbound)).toMatchObject({ ok: false, kind: "network" });

    const garbage = recordingFetch(() => new Response("<html>oops</html>", { status: 200 }));
    expect(await lookupRelease(garbage.outbound)).toMatchObject({ ok: false, kind: "shape" });

    const noAssets = recordingFetch(() => new Response(JSON.stringify({ tag_name: "v2.6.0" }), { status: 200 }));
    expect(await lookupRelease(noAssets.outbound)).toMatchObject({ ok: false, kind: "shape" });

    const building = recordingFetch(() => new Response(JSON.stringify(releasePayload("v2.6.0", [])), { status: 200 }));
    expect(await lookupRelease(building.outbound)).toMatchObject({ ok: false, kind: "assets" });
  });

  it("streams a release asset to disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "a8-update-dl-"));
    try {
      const { outbound } = recordingFetch(() => new Response(EXE_BYTES));
      const destination = path.join(dir, "Setup.exe");
      await downloadReleaseFile(outbound, `${REPO_DOWNLOAD}/${UPDATE_SETUP_ASSET}`, destination);
      expect(await verifyFileSha256(destination, EXE_SHA)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("update helper command", () => {
  it("invokes the staged script with named parameters, never a shell string", () => {
    const { command, args } = buildUpdateHelperCommand("C:\\app\\apply-update.ps1", "C:\\dl\\Setup.exe", 4321);
    expect(command).toBe("powershell.exe");
    expect(args).toEqual([
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\app\\apply-update.ps1",
      "-Installer", "C:\\dl\\Setup.exe", "-StudioPid", "4321",
    ]);
  });
});

describe("update routes", () => {
  let sandbox = "";

  beforeEach(async () => {
    sandbox = await mkdtemp(path.join(tmpdir(), "a8-update-routes-"));
    await rm(UPDATE_DOWNLOAD_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(UPDATE_DOWNLOAD_DIR, { recursive: true, force: true });
    if (sandbox !== "") {
      await rm(sandbox, { recursive: true, force: true });
      sandbox = "";
    }
  });

  it("stays closed without an installed manifest and never calls out", async () => {
    const { outbound, urls } = recordingFetch(() => new Response("{}", { status: 200 }));
    await withServer(makeDeps(sandbox, { outbound }), async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status).toEqual({ installed: false, updateAvailable: false });

      const download = await fetch(`${base}/api/update/download`, { method: "POST" });
      expect(download.status).toBe(409);

      const apply = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(apply.status).toBe(409);
    });
    expect(urls).toEqual([]);
  });

  it("treats an unreadable manifest as not installed", async () => {
    const { outbound, urls } = recordingFetch(() => new Response("{}", { status: 200 }));
    const deps = makeDeps(sandbox, { outbound, manifestPath: path.join(sandbox, "update.json") });
    await withServer(deps, async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status).toEqual({ installed: false, updateAvailable: false });
      const download = await fetch(`${base}/api/update/download`, { method: "POST" });
      expect(download.status).toBe(409);
    });
    expect(urls).toEqual([]);
  });

  it("reports a newer release as available", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const { outbound } = recordingFetch(() => new Response(JSON.stringify(goodRelease()), { status: 200 }));
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status).toEqual({
        installed: true,
        current: "2.5.13",
        latest: "2.6.0",
        checked: true,
        updateAvailable: true,
      });
    });
  });

  it("stays quiet when the installed version is current", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.6.0"));
    const { outbound } = recordingFetch(() => new Response(JSON.stringify(goodRelease()), { status: 200 }));
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status).toEqual({
        installed: true,
        current: "2.6.0",
        latest: "2.6.0",
        checked: true,
        updateAvailable: false,
      });
    });
  });

  it("answers checked:false when GitHub cannot be reached", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const { outbound } = recordingFetch(() => { throw new Error("offline"); });
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status.installed).toBe(true);
      expect(status.checked).toBe(false);
      expect(status.updateAvailable).toBe(false);
      expect(typeof status.error).toBe("string");
    });
  });

  it("treats a release whose artifacts are still uploading as nothing to install", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const { outbound } = recordingFetch(() => new Response(JSON.stringify(releasePayload("v2.6.0", [])), { status: 200 }));
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const status = await fetch(`${base}/api/update/status`).then((r) => r.json());
      expect(status).toEqual({ installed: true, current: "2.5.13", checked: true, updateAvailable: false });
    });
  });

  it("downloads, verifies, and promotes the installer pair", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const { outbound, urls } = recordingFetch((url) => {
      if (url.includes(UPDATE_CHECKSUM_ASSET)) {
        return new Response(`${EXE_SHA}  ${UPDATE_SETUP_ASSET}`, { status: 200 });
      }
      if (url.includes(UPDATE_SETUP_ASSET)) return new Response(EXE_BYTES, { status: 200 });
      return new Response(JSON.stringify(goodRelease()), { status: 200 });
    });
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/download`, { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, latest: "2.6.0" });
    });
    expect(urls.some((url) => url === UPDATE_RELEASE_API)).toBe(true);
    const installer = path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET);
    expect(await pathExists(installer)).toBe(true);
    expect(await verifyFileSha256(installer, EXE_SHA)).toBe(true);
    expect(await pathExists(`${installer}.part`)).toBe(false);
  });

  it("refuses a download whose bytes do not match the published checksum", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const { outbound } = recordingFetch((url) => {
      if (url.includes(UPDATE_CHECKSUM_ASSET)) {
        return new Response(`${"0".repeat(64)}  ${UPDATE_SETUP_ASSET}`, { status: 200 });
      }
      if (url.includes(UPDATE_SETUP_ASSET)) return new Response(EXE_BYTES, { status: 200 });
      return new Response(JSON.stringify(goodRelease()), { status: 200 });
    });
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/download`, { method: "POST" });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("checksum");
    });
    expect(await pathExists(path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET))).toBe(false);
    expect(await pathExists(path.join(UPDATE_DOWNLOAD_DIR, `${UPDATE_SETUP_ASSET}.part`))).toBe(false);
  });

  it("refuses a release whose asset URLs leave github.com", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const evil = releasePayload("v2.6.0", [
      { name: UPDATE_SETUP_ASSET, browser_download_url: "http://evil.example/Setup.exe" },
      { name: UPDATE_CHECKSUM_ASSET, browser_download_url: `${REPO_DOWNLOAD}/${UPDATE_CHECKSUM_ASSET}` },
    ]);
    const { outbound } = recordingFetch(() => new Response(JSON.stringify(evil), { status: 200 }));
    const deps = makeDeps(sandbox, { outbound, manifestPath });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/download`, { method: "POST" });
      expect(res.status).toBe(404);
    });
    expect(await pathExists(path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET))).toBe(false);
  });

  it("refuses to apply before anything has been downloaded", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const spawned: Array<{ command: string; args: string[] }> = [];
    const deps = makeDeps(sandbox, {
      manifestPath,
      spawnUpdateHelper: (command, args) => { spawned.push({ command, args }); },
    });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("not been downloaded");
    });
    expect(spawned).toEqual([]);
  });

  it("refuses to apply an installer that fails verification", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const installer = path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET);
    await mkdir(UPDATE_DOWNLOAD_DIR, { recursive: true });
    await writeFile(installer, EXE_BYTES);
    await writeFile(`${installer}.sha256`, `${"0".repeat(64)}  ${UPDATE_SETUP_ASSET}`);
    const spawned: Array<{ command: string; args: string[] }> = [];
    const deps = makeDeps(sandbox, {
      manifestPath,
      spawnUpdateHelper: (command, args) => { spawned.push({ command, args }); },
    });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("verification");
    });
    expect(spawned).toEqual([]);
  });

  it("refuses to apply while a build is running", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const installer = path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET);
    await mkdir(UPDATE_DOWNLOAD_DIR, { recursive: true });
    await writeFile(installer, EXE_BYTES);
    await writeFile(`${installer}.sha256`, `${EXE_SHA}  ${UPDATE_SETUP_ASSET}`);
    const deps = makeDeps(sandbox, {
      manifestPath,
      running: true,
      spawnUpdateHelper: () => { throw new Error("must not spawn"); },
    });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("busy");
    });
  });

  it("refuses to apply when no helper launcher is wired", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const installer = path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET);
    await mkdir(UPDATE_DOWNLOAD_DIR, { recursive: true });
    await writeFile(installer, EXE_BYTES);
    await writeFile(`${installer}.sha256`, `${EXE_SHA}  ${UPDATE_SETUP_ASSET}`);
    await withServer(makeDeps(sandbox, { manifestPath }), async (base) => {
      const res = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("cannot install updates");
    });
  });

  it("answers ping, enforces methods, and falls through on unknown paths", async () => {
    const deps = makeDeps(sandbox, {});
    await withServer(deps, async (base) => {
      expect(await fetch(`${base}/api/update/ping`).then((r) => r.json())).toEqual({ ok: true });
      expect((await fetch(`${base}/api/update/status`, { method: "POST" })).status).toBe(405);
      expect((await fetch(`${base}/api/update/download`)).status).toBe(405);
      expect((await fetch(`${base}/api/update/apply`)).status).toBe(405);
      // Not an update path: the server's generic API guard answers instead.
      expect((await fetch(`${base}/api/update`)).status).toBe(405);
    });
  });

  it("spawns the helper, answers first, and then shuts Studio down", async () => {
    const manifestPath = path.join(sandbox, "update.json");
    await writeFile(manifestPath, updateManifestJson("2.5.13"));
    const helperPath = path.join(sandbox, UPDATE_HELPER_FILE);
    await writeFile(helperPath, "# helper stand-in");
    const installer = path.join(UPDATE_DOWNLOAD_DIR, UPDATE_SETUP_ASSET);
    await mkdir(UPDATE_DOWNLOAD_DIR, { recursive: true });
    await writeFile(installer, EXE_BYTES);
    await writeFile(`${installer}.sha256`, `${EXE_SHA}  ${UPDATE_SETUP_ASSET}`);

    const spawned: Array<{ command: string; args: string[] }> = [];
    const deps = makeDeps(sandbox, {
      manifestPath,
      spawnUpdateHelper: (command, args) => { spawned.push({ command, args }); },
    });
    await withServer(deps, async (base) => {
      const res = await fetch(`${base}/api/update/apply`, { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, restarting: true });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]!.command).toBe("powershell.exe");
      expect(spawned[0]!.args).toContain(helperPath);
      expect(spawned[0]!.args).toContain(installer);
      expect(spawned[0]!.args).toContain(String(process.pid));

      await new Promise((resolve) => setTimeout(resolve, 400));
      await expect(fetch(`${base}/api/update/ping`)).rejects.toBeTruthy();
    });
  });
});

describe("update UI and packaging contract", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const publicDir = path.join(root, "apps", "web-studio", "public");

  it("ships the banner, its script, and script order in index.html", async () => {
    const html = await readFile(path.join(publicDir, "index.html"), "utf8");
    expect(html).toContain('id="update-banner"');
    expect(html).toContain('id="update-run"');
    expect(html).toContain('id="update-dismiss"');
    const updateAt = html.indexOf("/studio/app-update.js");
    const bootAt = html.indexOf("/studio/app-boot.js");
    expect(updateAt).toBeGreaterThan(-1);
    expect(bootAt).toBeGreaterThan(updateAt);
  });

  it("registers the update script with the static shell", async () => {
    const source = await readFile(path.join(root, "apps", "web-studio", "src", "routes", "static.ts"), "utf8");
    expect(source).toContain('"update",');
  });

  it("drives all four update endpoints from the client", async () => {
    const source = await readFile(path.join(publicDir, "app-update.js"), "utf8");
    for (const route of ["status", "download", "apply", "ping"]) {
      expect(source).toContain(`/api/update/${route}`);
    }
    expect(source).not.toContain("innerHTML"); // the banner only ever sets text
  });

  it("styles the banner from the design tokens", async () => {
    const css = await readFile(path.join(publicDir, "style.css"), "utf8");
    expect(css).toContain(".update-banner {");
    expect(css).toContain("var(--warning)");
  });

  it("pins the installed-build chain: launcher env, helper script, packaging", async () => {
    const launcher = await readFile(path.join(root, "apps", "desktop", "windows", "launcher.vbs"), "utf8");
    expect(launcher).toContain("AUTHENIK8_UPDATE_MANIFEST");
    expect(launcher).toContain("update.json");

    const helper = await readFile(path.join(root, "apps", "desktop", "windows", "apply-update.ps1"), "utf8");
    expect(helper).toContain("$Installer");
    expect(helper).toContain("$StudioPid");
    expect(helper).toContain("/SILENT");

    const packaging = await readFile(path.join(root, "scripts", "package-windows-studio.mjs"), "utf8");
    expect(packaging).toContain("update.json");
    expect(packaging).toContain("apply-update.ps1");

    const workflow = await readFile(path.join(root, ".github", "workflows", "release-windows-studio.yml"), "utf8");
    expect(workflow).toContain("APP_VERSION: ${{ github.ref_name }}");
  });
});
