import { readFileSync, statSync } from "node:fs";
import path from "node:path";

function pushIf(candidates: string[], candidate: string | undefined): void {
  if (candidate !== undefined && candidate.length > 0) candidates.push(candidate);
}

/** Parse an npm-generated Windows .cmd shim to recover the real executable path. */
function exeFromCmdShim(cmdPath: string): string | null {
  try {
    const content = readFileSync(cmdPath, "utf8");
    // Typical npm shim: "%dp0%\node_modules\@opencode\cli\bin\opencode.exe"   %*
    const m = /"%dp0%\\([^"]+\.exe)"/i.exec(content);
    if (!m) return null;
    return path.resolve(path.dirname(cmdPath), m[1]!.replace(/\\/g, path.sep));
  } catch (err) {
    // Non-critical: missing/unreadable shim means we cannot recover a path from it.
    void err;
    return null;
  }
}

function windowsCandidates(env: NodeJS.ProcessEnv, home: string): string[] {
  const candidates: string[] = [];
  const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const localAppData = env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
  // npm global install layout (most common when installed via `npm i -g`).
  pushIf(candidates, path.join(appData, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  // Parse the npm .cmd shim when present (covers custom npm prefixes/layouts).
  pushIf(candidates, exeFromCmdShim(path.join(appData, "npm", "opencode.cmd")) ?? undefined);
  // Official installer layout.
  pushIf(candidates, path.join(home, ".opencode", "bin", "opencode.exe"));
  pushIf(candidates, path.join(localAppData, "opencode", "bin", "opencode.exe"));
  return candidates;
}

/**
 * Resolve a directly spawnable opencode executable, or null when nothing
 * verifiable exists. The agent runtime spawns with no shell, so npm's `.cmd`
 * shims never resolve on Windows - the underlying binary the shim wraps is
 * what must be handed to spawn. OPENCODE_PATH is the explicit override and is
 * honored like any candidate: only when it exists.
 */
export function resolveOpenCodePath(
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
): string | null {
  const candidates: string[] = [];
  pushIf(candidates, env.OPENCODE_PATH);
  if (platform === "win32") {
    candidates.push(...windowsCandidates(env, home));
  } else {
    pushIf(candidates, path.join(home, ".opencode", "bin", "opencode"));
  }

  for (const candidate of candidates) {
    try {
      statSync(candidate);
      return candidate;
    } catch (err) {
      // Non-critical: candidate not present; try the next known layout.
      void err;
    }
  }
  // Nothing verifiable: fall back to the bare command. A PATH-based spawn
  // works without a shell on POSIX; on Windows it fails closed with runtime
  // guidance surfaced by the agent.
  return null;
}
