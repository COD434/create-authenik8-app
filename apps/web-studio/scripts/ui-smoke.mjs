// Studio UI smoke test (manual, needs a running Studio server).
//
// Usage:
//   node scripts/ui-smoke.mjs [baseUrl]
// Defaults to http://127.0.0.1:4871. Requires playwright installed somewhere
// reachable (run from a directory with playwright, or set PLAYWRIGHT_PATH).
//
// Checks: page loads with no console/page errors, update banner stays hidden
// on a dev server, OpenCode toggle settles to
// the right state, model list follows the toggle, New session works, Build
// with agent opens/closes, Export link points at /api/export.

import { createRequire } from "node:module";

const baseUrl = process.argv[2] ?? process.env.STUDIO_URL ?? "http://127.0.0.1:4871";

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  const require = createRequire(process.env.PLAYWRIGHT_PATH ?? process.cwd() + "/");
  ({ chromium } = require("playwright"));
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });

const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) process.exitCode = 1;
};

try {
  await page.goto(`${baseUrl}/studio`, { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForTimeout(2000);
  check("page loads", true);

  // Installed builds only (ADR-0011): a dev server must show no banner.
  const bannerHidden = await page.locator("#update-banner").isHidden();
  check("update banner hidden in dev", bannerHidden);

  const initial = await page.locator("#use-opencode").isChecked();
  const initialModels = await page.locator("#model option").count();
  check("model list populated", initialModels > 0, `${initialModels} options, opencode=${initial}`);

  await page.locator("#new-chat").click();
  await page.waitForTimeout(500);
  check("new session", true);

  await page.locator("#agent-btn").click();
  await page.waitForTimeout(500);
  const agentOpen = await page.locator("#agent-overlay").isVisible();
  await page.locator("#agent-close").click();
  await page.waitForTimeout(300);
  const agentClosed = !(await page.locator("#agent-overlay").isVisible());
  check("build with agent open/close", agentOpen && agentClosed);

  await page.locator("label.opencode-toggle").click();
  await page.waitForTimeout(1500);
  const off = await page.locator("#use-opencode").isChecked();
  const offModels = await page.locator("#model option").count();
  check("toggle off reloads OpenRouter models", off === false && offModels > 0 && offModels < 50, `${offModels} options`);

  await page.locator("label.opencode-toggle").click();
  await page.waitForTimeout(1500);
  const on = await page.locator("#use-opencode").isChecked();
  const onModels = await page.locator("#model option").count();
  check("toggle on reloads OpenCode models", on === true && onModels > 50, `${onModels} options`);

  const exportHref = await page.locator("#export-btn").getAttribute("href");
  check("export link", exportHref === "/api/export", String(exportHref));

  const realErrors = errors.filter((e) => !/favicon/i.test(e));
  check("no console/page errors", realErrors.length === 0, realErrors.slice(0, 3).join(" | "));
} catch (error) {
  check("smoke run", false, error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
}
