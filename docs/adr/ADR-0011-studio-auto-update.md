# ADR-0011: Studio Auto-Update (Download, Verify, One-Click Restart)

## Status

Accepted (2026-12, Windows installer auto-update)

## Context

Users who installed Studio from `Authenik8-Studio-Setup.exe` have no way to get
a fix. The release pipeline already publishes exactly what an update needs on
every `v*` tag (`.github/workflows/release-windows-studio.yml`):

- `Authenik8-Studio-Setup.exe` (Inno Setup, per-user, `PrivilegesRequired=lowest`)
- `Authenik8-Studio-Setup.exe.sha256` (`<hash>  Authenik8-Studio-Setup.exe`)

but the running application never learns that a newer tag exists, and a user who
downloaded a buggy build must find the download page and reinstall by hand.

Updating means **executing a downloaded binary**, which crosses a trust
boundary. The canon requires that boundary to be designed, recorded, and
verified, not improvised inside a button handler.

## Decision

Auto-download the published installer, verify its SHA-256 against the
published checksum, and let the user trigger the install with one click.
Nothing installs while the user is working, and nothing runs unattended.

**Scope: installed Windows builds only.** Dev (`npm run dev`) and npm launcher
runs never see the update UI or the update routes.

### How the build knows it is installed

- `scripts/package-windows-studio.mjs` writes `update.json`
  (`{ "version", "repo", "setupAsset" }`) into the staged build, using the same
  `APP_VERSION` the workflow passes to Inno Setup, so the manifest version and
  the installer's recorded version cannot drift.
- `apps/desktop/windows/launcher.vbs` (the only entry point of an installed
  build) sets `AUTHENIK8_UPDATE_MANIFEST` to that file's absolute path.
- The server gates every update route on `deps.updateManifestPath`. No manifest
  path means no status, no download, no apply. This is the deny-by-default
  switch; there is no second condition to bypass.

### Server routes (`src/routes/update.ts`)

| Route | Behavior |
| --- | --- |
| `GET /api/update/status` | Reads the manifest, fetches `https://api.github.com/repos/COD434/create-authenik8-app/releases/latest`, compares versions. Network or shape failures answer `checked: false`; they never fail the page. |
| `POST /api/update/download` | Downloads the `.sha256` and the `.exe` as `.part` files, verifies SHA-256, then renames both into place. A mismatch deletes the download and answers `422`. |
| `POST /api/update/apply` | Re-verifies the stored SHA-256 immediately before running anything, refuses while a build is running, responds `200`, spawns the staged helper detached, then shuts Studio down exactly like `POST /api/studio/quit`. |
| `GET /api/update/ping` | Cheap liveness probe so the open tab can reload itself when Studio comes back. |

All four live behind the existing local-mutation guard in `handle()` and use
`integrationFetch` (injectable in tests) like the other outbound routes.

### Install and restart

1. `apply-update.ps1` (staged next to `launcher.vbs`) waits up to two minutes
   for the Studio process to exit, so no file the installer must replace is
   locked.
2. It runs the verified installer with `/SILENT /SUPPRESSMSGBOXES /NORESTART`
   and logs the exit code to `%LOCALAPPDATA%\Authenik8\Studio\update.log`.
3. It relaunches `launcher.vbs` in a `finally` block, so the user gets Studio
   back even when the install failed.
4. The open tab polls `/api/update/ping` and reloads when the server answers.

The user's choice is explicit: the banner offers "Update and restart" and
"Later". "Later" remembers the version in `localStorage`; a newer version shows
the banner again.

### What SHA-256 verification does and does not do

- It does: catch a corrupted or transit-tampered download, and force a
  mismatch to fail closed instead of executing.
- It does not: establish publisher identity. The checksum file comes from the
  same release as the installer, so it authenticates nothing about the
  release itself. Publisher identity is the Authenticode layer
  (`WINDOWS_SIGNING_CERT_BASE64` / `WINDOWS_SIGNING_CERT_PASSWORD`); until
  those secrets are configured, releases are unsigned and the release notes
  say so. The ADR records this so nobody mistakes a green checksum for a
  signed binary.

### Guardrails kept from the existing architecture

- Asset URLs are accepted only when they come from the GitHub API response,
  are `https:`, and point at `github.com` (SSRF stays closed).
- No shell interpolation anywhere: the helper is spawned with an argument
  array; paths are never concatenated into a command string.
- The download lives in the OS temp directory, never in the user's workspace
  or sandbox.
- No telemetry, no background check: the status call happens once when the
  Studio page loads, and only in installed builds.

## Consequences

- Installed users get fixes without visiting the download page; npm/dev users
  are unaffected.
- The update banner occupies a strip at the top of the workspace only when an
  update exists, and it never blocks the app.
- A GitHub outage or rate limit (60 unauthenticated requests/hour/IP) shows no
  banner rather than an error; the next page load retries.
- The packaging script now imports `apps/web-studio/dist/update.js`, so it
  keeps its existing precondition: `npm run build` runs first (it already
  copies `dist/` for every package).
- Re-running the installer over an existing install is already Inno Setup's
  normal upgrade path (same `AppId`), so no migration is involved.

## Boundary Checklist

- Trust boundary: executing a downloaded installer. Crossing it requires the
  stored SHA-256 to verify immediately before spawn (re-checked in `apply`,
  not only at download time).
- Data owner: GitHub Releases of `COD434/create-authenik8-app` for artifacts;
  `update.json` (written by our own packaging) for the current version.
- Local-only: routes bind through the loopback server and the local-mutation
  guard; the only outbound calls are to `api.github.com` and `github.com`.
- Deny by default: no `AUTHENIK8_UPDATE_MANIFEST`, no update routes.
- Tests: version compare, checksum parse/verify, manifest parse, release
  lookup and URL validation, route gating, download success/mismatch, apply
  gating/verification/spawn, banner absence in dev.

## Revisit If

- A shared or machine-wide install (elevated) is introduced: the silent
  per-user upgrade path must be redesigned.
- The release source moves off GitHub Releases: `lookupRelease` and the
  packaging manifest are the two places to change.
- Authenticode secrets are configured: the apply path should additionally
  verify the signature (not just the checksum) before spawn.
- Studio ships on other platforms: the launcher-owned manifest env var and
  the PowerShell helper are Windows-specific by design.
