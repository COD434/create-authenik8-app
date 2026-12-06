import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { formatFindings, runDesignChecks } from "@authenik8/design";
import { auditProject, formatCanonFindings } from "@authenik8/engineering-canon";
import type { ToolDefinition } from "@authenik8/models";

import { PLAN_MAX_STEPS, PLAN_MAX_TITLE_CHARS, planArgsSchema, summarizePlan } from "./plan.js";

/**
 * Sandboxed file tools for the studio agent loop.
 *
 * Scope discipline: every path a model supplies is resolved against the
 * sandbox root and rejected unless it stays inside it. Absolute and
 * drive-rooted forms are rejected BEFORE resolution (on Windows,
 * `path.resolve("C:\\sb", "/x")` escapes to "C:\\x"), and the resolved
 * result is re-verified. Tool results are size-capped before being fed
 * back to the model.
 */

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_TOOL_RESULT_CHARS = 16_000;
export const MAX_LIST_ENTRIES = 500;
/**
 * Studio-owned state (the durable session log) is not part of the project:
 * the model may neither read nor overwrite it, and listings skip it.
 */
export const RESERVED_DIR = ".authenik8";

export type ToolOutcome = {
  ok: boolean;
  /** JSON-ish text fed back to the model as the tool result. */
  result: string;
  /** Child transcript UUID for a delegated call; local UI metadata. */
  childId?: string;
};

const listArgsSchema = z.object({ path: z.string().max(200).optional() });
const readArgsSchema = z.object({ path: z.string().min(1).max(200) });
const writeArgsSchema = z.object({
  path: z.string().min(1).max(200),
  content: z.string().max(300_000),
});
const auditArgsSchema = z.object({ path: z.string().max(200).optional() });
const canonAuditArgsSchema = z.object({
  path: z.string().max(200).optional(),
  strict: z.boolean().optional(),
});
const scaffoldArgsSchema = z.object({
  path: z.string().max(200).optional(),
  name: z.string().max(80).optional(),
  force: z.boolean().optional(),
  variant: z.enum(["landing", "dashboard"]).optional(),
  includeDesignSystem: z.boolean().optional(),
});

export const toolDefinitions: ToolDefinition[] = [
  {
    name: "list_files",
    description:
      "List every file in the sandbox project as relative paths. Call this first to see the project state.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Sub-directory to list; defaults to the project root." } },
    },
  },
  {
    name: "read_file",
    description: "Read a text file from the sandbox project. Path is relative to the project root.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "File to read, relative to the project root." } },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description:
      "Create or overwrite a text file in the sandbox project. Path is relative to the project root; parent directories are created automatically.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to write, relative to the project root." },
        content: { type: "string", description: "Full file contents (UTF-8 text)." },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "scaffold_web_ui",
    description:
      "Create a polished, previewable static web UI starter (index.html + styles.css) with Authenik8-style design tokens (CSS custom properties), responsive layout, and accessible focus states. Also creates a passing design/tokens.json + DESIGN.md bundle by default. Use for a new web app/site before adding features. Does not overwrite existing files unless force is true.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory to scaffold relative to the project root; defaults to '.'." },
        name: { type: "string", description: "App/site name to place in the shell (optional)." },
        force: { type: "boolean", description: "Overwrite existing index.html/styles.css (default false)." },
        variant: { type: "string", description: "Starter layout: 'landing' (marketing/site) or 'dashboard' (app UI). Defaults to 'landing'." },
        includeDesignSystem: { type: "boolean", description: "Also create design/tokens.json + DESIGN.md (default true)." },
      },
    },
  },
  {
    name: "design_audit",
    description:
      "Run the Authenik8 design-system checks (A8-DS-001 schema, A8-DS-002 required token groups, A8-DS-003 WCAG AA contrast, A8-DS-004 DESIGN.md sync) on a design directory containing tokens.json. Run this after writing or changing design tokens, and fix every failed check.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Design-system directory relative to the project root; defaults to 'design'.",
        },
      },
    },
  },
  {
    name: "canon_audit",
    description:
      "Run the mechanical engineering-canon audit on a project directory: import cycles (A8-ARCH-12), oversized units (A8-READ-01), any (A8-TS-01), type suppression (A8-TS-10), swallowed errors (A8-REL-05), secret literals and browser token storage (A8-SEC-04), raw HTML sinks (A8-SEC-08), unsafe SQL (A8-DATA-07), and related checks. Run after writing source files, and fix every critical or high finding. Findings are leads: verify them in context.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Project directory relative to the project root; defaults to the whole project.",
        },
        strict: {
          type: "boolean",
          description: "Also fail on medium and low findings; defaults to false.",
        },
      },
    },
  },
  {
    name: "update_plan",
    description:
      "Record or update a short plan for a multi-step build. Call this once before writing a multi-file project, then again when a step starts or completes. Keep 3 to 8 outcome-focused steps. The plan is shown to the user; this tool does not execute anything.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Ordered plan steps, at most 8.",
          minItems: 1,
          maxItems: PLAN_MAX_STEPS,
          items: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "Short step title, at most 120 characters.",
                minLength: 1,
                maxLength: PLAN_MAX_TITLE_CHARS,
              },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "completed"],
                description: "Current state of the step.",
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
];

/**
 * Resolve a model-supplied path inside the sandbox, or null when it tries
 * to escape. Rejects absolute/rooted forms before resolution and re-verifies
 * the resolved location afterwards.
 */
export function resolveInsideSandbox(sandboxRoot: string, requested: string): string | null {
  const trimmed = requested.trim();
  if (trimmed === "" || path.isAbsolute(trimmed)) return null;
  const resolved = path.resolve(sandboxRoot, trimmed);
  const relative = path.relative(sandboxRoot, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  const first = relative.split(path.sep)[0];
  if (first !== undefined && first.toLowerCase() === RESERVED_DIR) return null;
  return resolved;
}

function truncate(result: string): string {
  if (result.length <= MAX_TOOL_RESULT_CHARS) return result;
  return `${result.slice(0, MAX_TOOL_RESULT_CHARS)}\n...[truncated]`;
}

async function walk(root: string, dir: string, out: string[], depth: number): Promise<void> {
  if (out.length >= MAX_LIST_ENTRIES || depth > 8) return;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (out.length >= MAX_LIST_ENTRIES) return;
    const name = entry.name.toLowerCase();
    if (name === "node_modules" || name === ".git" || name === RESERVED_DIR) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(root, full, out, depth + 1);
    } else {
      out.push(path.relative(root, full));
    }
  }
}

type ToolHandler = (args: unknown, sandboxRoot: string) => ToolOutcome | Promise<ToolOutcome>;

function updatePlanHandler(args: unknown): ToolOutcome {
  const parsed = planArgsSchema.parse(args);
  return { ok: true, result: summarizePlan({ steps: parsed.steps }) };
}

async function listFilesHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = listArgsSchema.parse(args ?? {});
  const dir = parsed.path === undefined || parsed.path === "." || parsed.path === ""
    ? sandboxRoot
    : resolveInsideSandbox(sandboxRoot, parsed.path);
  if (dir === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  const files: string[] = [];
  await walk(sandboxRoot, dir, files, 0);
  return { ok: true, result: truncate(JSON.stringify({ files: files.sort() })) };
}

async function readFileHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = readArgsSchema.parse(args);
  const file = resolveInsideSandbox(sandboxRoot, parsed.path);
  if (file === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  const content = await readFile(file, "utf8");
  if (content.length > MAX_FILE_BYTES) {
    return { ok: false, result: `Error: file is larger than ${MAX_FILE_BYTES} bytes.` };
  }
  return { ok: true, result: truncate(content) };
}

async function writeFileHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = writeArgsSchema.parse(args);
  const file = resolveInsideSandbox(sandboxRoot, parsed.path);
  if (file === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  if (Buffer.byteLength(parsed.content, "utf8") > MAX_FILE_BYTES) {
    return { ok: false, result: `Error: content exceeds ${MAX_FILE_BYTES} bytes.` };
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, parsed.content, "utf8");
  return { ok: true, result: `wrote ${parsed.path} (${Buffer.byteLength(parsed.content, "utf8")} bytes)` };
}

const STARTER_DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{APP_NAME}}</title>
  <meta name="description" content="{{APP_NAME}} — built with Authenik8." />
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="app-body">
  <a class="skip-link" href="#main">Skip to content</a>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-name">{{APP_NAME}}</span>
      </div>
      <nav class="side-nav" aria-label="Primary">
        <a class="side-link is-active" href="#">Overview</a>
        <a class="side-link" href="#">Projects</a>
        <a class="side-link" href="#">Activity</a>
        <a class="side-link" href="#">Settings</a>
      </nav>
      <div class="sidebar-foot">
        <p class="sidebar-label">Workspace</p>
        <p class="sidebar-value">Authenik8 Studio</p>
      </div>
    </aside>
    <div class="app-main">
      <header class="app-topbar">
        <div>
          <p class="eyebrow">Overview</p>
          <h1 class="app-title">Welcome back</h1>
        </div>
        <div class="actions">
          <button class="btn btn-ghost" type="button">Export</button>
          <button class="btn" type="button">New item</button>
        </div>
      </header>
      <main id="main" class="app-content">
        <section class="stats" aria-label="Key metrics">
          <article class="stat-card"><p class="metric-label">Active projects</p><p class="stat-value">12</p><p class="stat-note">3 updated today</p></article>
          <article class="stat-card"><p class="metric-label">Tasks done</p><p class="stat-value">48</p><p class="stat-note">+18% this week</p></article>
          <article class="stat-card"><p class="metric-label">Health</p><p class="stat-value">Good</p><p class="stat-note">No blockers</p></article>
        </section>
        <section class="panel-card">
          <div class="panel-top"><span class="panel-title">Recent activity</span><span class="meta">Live</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Item</th><th>Status</th><th>Owner</th><th>Updated</th></tr></thead>
              <tbody>
                <tr><td>Project shell</td><td><span class="pill pill-ok">Ready</span></td><td>You</td><td>Just now</td></tr>
                <tr><td>Design tokens</td><td><span class="pill pill-ok">Ready</span></td><td>You</td><td>Today</td></tr>
                <tr><td>First feature</td><td><span class="pill">Planned</span></td><td>You</td><td>Next</td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  </div>
</body>
</html>
`;

const STARTER_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{APP_NAME}}</title>
  <meta name="description" content="{{APP_NAME}} — built with Authenik8." />
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="container nav">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-name">{{APP_NAME}}</span>
      </div>
      <nav class="nav-links" aria-label="Primary">
        <a href="#features">Features</a>
        <a href="#about">About</a>
        <a class="btn btn-small" href="#get-started">Get started</a>
      </nav>
    </div>
  </header>

  <main id="main">
    <section class="hero">
      <div class="container hero-grid">
        <div class="hero-copy">
          <p class="eyebrow">Built with Authenik8</p>
          <h1>Make something people actually want to use.</h1>
          <p class="lede">A clean, modern starting point with design tokens, responsive layout, and accessible defaults. Replace this copy with your real product story.</p>
          <div class="actions">
            <a class="btn" id="get-started" href="#features">Explore features</a>
            <a class="btn btn-ghost" href="#about">Learn more</a>
          </div>
          <p class="meta">Preview updates as you build.</p>
        </div>
        <div class="hero-panel" aria-label="Product preview">
          <div class="panel-card">
            <div class="panel-top">
              <span class="dot"></span><span class="dot"></span><span class="dot"></span>
              <span class="panel-title">Live preview</span>
            </div>
            <div class="panel-body">
              <div class="metric">
                <span class="metric-label">Status</span>
                <span class="metric-value">Ready to build</span>
              </div>
              <div class="metric">
                <span class="metric-label">Design</span>
                <span class="metric-value">Token-based</span>
              </div>
              <div class="progress" role="img" aria-label="Build progress">
                <span class="progress-bar" style="width: 72%"></span>
              </div>
              <p class="panel-note">Ship the interface. Keep the foundation solid.</p>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="features">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">Features</p>
          <h2>Designed to feel finished from the start.</h2>
          <p class="section-lede">Swap these cards for the real value your app delivers.</p>
        </div>
        <div class="cards">
          <article class="card">
            <div class="card-icon" aria-hidden="true">✦</div>
            <h3>Clear hierarchy</h3>
            <p>Type, spacing, and color work together so the important thing is obvious.</p>
          </article>
          <article class="card">
            <div class="card-icon" aria-hidden="true">◈</div>
            <h3>Responsive by default</h3>
            <p>Layouts adapt from phone to desktop without breaking the experience.</p>
          </article>
          <article class="card">
            <div class="card-icon" aria-hidden="true">⬡</div>
            <h3>Accessible basics</h3>
            <p>Contrast, focus states, labels, and semantics are built in from the start.</p>
          </article>
        </div>
      </div>
    </section>

    <section class="section section-muted" id="about">
      <div class="container about">
        <div>
          <p class="eyebrow">About</p>
          <h2>Tell the real story.</h2>
        </div>
        <p class="about-copy">Replace this section with what the product does, who it is for, and why it matters. Real copy beats placeholder text every time.</p>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-row">
      <span>{{APP_NAME}}</span>
      <span class="footer-muted">Made in Authenik8 Studio</span>
    </div>
  </footer>
</body>
</html>
`;

function starterIndexHtml(appName: string, variant: "landing" | "dashboard"): string {
  const safe = appName.replace(/[<>&"]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[ch] ?? ch));
  const template = variant === "dashboard" ? STARTER_DASHBOARD_HTML : STARTER_INDEX_HTML;
  return template.replaceAll("{{APP_NAME}}", safe);
}

function starterDesignTokens(appName: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    name: appName,
    color: {
      groups: {
        base: { bg: "#0B0F14", surface: "#121826", text: "#E8EDF5", muted: "#9AA7B8", line: "#26324A" },
        brand: { accent: "#5EE2A0", accentInk: "#072315" },
      },
      contrastPairs: [
        { foreground: "color.base.text", background: "color.base.bg", kind: "body" },
        { foreground: "color.base.text", background: "color.base.surface", kind: "body" },
        { foreground: "color.brand.accentInk", background: "color.brand.accent", kind: "body" },
      ],
    },
    typography: { family: "ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif", scale: { body: "16px", heading: "36px" } },
    spacing: { scale: { sm: "8px", md: "16px", lg: "24px", xl: "40px" } },
  }, null, 2) + "\n";
}

function starterDesignMd(appName: string): string {
  return `# ${appName} Design System

## Brand
- Product: ${appName}
- Voice: clear, confident, practical

## Palette
- Background: #0B0F14
- Surface: #121826
- Text: #E8EDF5
- Muted: #9AA7B8
- Accent: #5EE2A0
- Accent ink: #072315

## Typography
- Font: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif
- Body: 16px
- Heading: 36px

## Spacing
- 8px / 16px / 24px / 40px
`;
}

const STARTER_STYLES = `/* Authenik8 starter design tokens */
:root {
  --bg: #0b0f14;
  --bg-elevated: #121826;
  --surface: #151c2c;
  --surface-2: #1a2335;
  --text: #e8edf5;
  --muted: #9aa7b8;
  --line: #26324a;
  --accent: #5ee2a0;
  --accent-ink: #072315;
  --radius: 14px;
  --radius-sm: 10px;
  --shadow: 0 10px 30px rgba(0, 0, 0, 0.25);
  --font: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
  --max: 1120px;
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; font-family: var(--font); line-height: 1.6; color: var(--text); background: radial-gradient(1200px 500px at 20% -10%, #18304a 0%, transparent 60%), var(--bg); }
img, svg { display: block; max-width: 100%; }
a { color: inherit; text-decoration: none; }
p, h1, h2, h3 { margin: 0; }
h1 { font-size: clamp(2rem, 5vw, 3.6rem); line-height: 1.1; letter-spacing: -0.02em; }
h2 { font-size: clamp(1.5rem, 3vw, 2.2rem); line-height: 1.2; letter-spacing: -0.01em; }
h3 { font-size: 1.1rem; line-height: 1.3; }
.container { width: min(var(--max), calc(100% - 48px)); margin: 0 auto; }
.skip-link { position: absolute; left: -9999px; top: 8px; background: var(--accent); color: var(--accent-ink); padding: 10px 14px; border-radius: 8px; z-index: 100; }
.skip-link:focus { left: 8px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

.site-header { position: sticky; top: 0; backdrop-filter: blur(10px); background: rgba(11, 15, 20, 0.75); border-bottom: 1px solid rgba(255,255,255,0.06); z-index: 10; }
.nav { display: flex; align-items: center; justify-content: space-between; gap: 24px; min-height: 72px; }
.brand { display: inline-flex; align-items: center; gap: 12px; font-weight: 700; }
.brand-mark { width: 14px; height: 14px; border-radius: 4px; background: linear-gradient(135deg, var(--accent), #7cc7ff); box-shadow: 0 0 0 6px rgba(94,226,160,0.1); }
.nav-links { display: flex; align-items: center; gap: 20px; color: var(--muted); font-size: 0.95rem; }
.nav-links a:hover { color: var(--text); }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 14px 22px; border-radius: 10px; background: var(--accent); color: var(--accent-ink); font-weight: 700; border: 1px solid transparent; cursor: pointer; transition: transform 120ms ease, filter 120ms ease; }
.btn:hover { filter: brightness(1.04); transform: translateY(-1px); }
.btn:active { transform: translateY(0); }
.btn-ghost { background: transparent; color: var(--text); border-color: var(--line); }
.btn-ghost:hover { background: rgba(255,255,255,0.04); }
.btn-small { padding: 10px 16px; }

.hero { padding: 72px 0 40px; }
.hero-grid { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 40px; align-items: center; }
.eyebrow { color: var(--accent); font-size: 0.82rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 16px; }
.lede { margin-top: 20px; color: var(--muted); font-size: 1.1rem; max-width: 58ch; }
.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 28px; }
.meta { margin-top: 20px; color: var(--muted); font-size: 0.9rem; }

.hero-panel { min-width: 0; }
.panel-card { background: linear-gradient(180deg, var(--surface-2), var(--surface)); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); overflow: hidden; }
.panel-top { display: flex; align-items: center; gap: 8px; padding: 14px 18px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 0.85rem; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: #33415e; }
.panel-title { margin-left: 8px; }
.panel-body { padding: 24px; display: grid; gap: 16px; }
.metric { display: flex; justify-content: space-between; gap: 16px; padding-bottom: 14px; border-bottom: 1px solid rgba(255,255,255,0.06); }
.metric-label { color: var(--muted); }
.metric-value { font-weight: 600; }
.progress { height: 10px; background: #0d1422; border-radius: 999px; overflow: hidden; border: 1px solid var(--line); }
.progress-bar { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), #7cc7ff); border-radius: 999px; }
.panel-note { color: var(--muted); font-size: 0.92rem; }

.section { padding: 64px 0; }
.section-muted { background: rgba(255,255,255,0.02); border-top: 1px solid rgba(255,255,255,0.04); border-bottom: 1px solid rgba(255,255,255,0.04); }
.section-head { max-width: 640px; margin-bottom: 32px; }
.section-lede { margin-top: 14px; color: var(--muted); }
.cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 24px; }
.card-icon { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 10px; background: rgba(94,226,160,0.1); color: var(--accent); margin-bottom: 16px; font-size: 1.1rem; }
.card p { margin-top: 10px; color: var(--muted); }

.about { display: grid; grid-template-columns: 0.8fr 1.2fr; gap: 32px; align-items: start; }
.about-copy { color: var(--muted); font-size: 1.05rem; max-width: 62ch; }
.site-footer { padding: 28px 0 40px; color: var(--muted); font-size: 0.9rem; }
.footer-row { display: flex; justify-content: space-between; gap: 16px; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 24px; }
.footer-muted { color: #7f8da1; }

@media (max-width: 900px) {
  .hero-grid, .about { grid-template-columns: 1fr; }
  .cards { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .nav { flex-wrap: wrap; padding: 14px 0; }
  .nav-links { width: 100%; justify-content: space-between; flex-wrap: wrap; }
  .hero { padding-top: 48px; }
  .actions { flex-direction: column; align-items: flex-start; }
  .footer-row { flex-direction: column; }
}

/* Dashboard variant */
.app-body { min-height: 100vh; }
.app-shell { display: grid; grid-template-columns: 260px minmax(0, 1fr); min-height: 100vh; }
.sidebar { padding: 28px 20px; border-right: 1px solid var(--line); background: rgba(10, 14, 20, 0.7); display: flex; flex-direction: column; gap: 28px; }
.side-nav { display: grid; gap: 6px; }
.side-link { padding: 10px 12px; border-radius: 10px; color: var(--muted); }
.side-link:hover { color: var(--text); background: rgba(255,255,255,0.04); }
.side-link.is-active { color: var(--text); background: rgba(94,226,160,0.1); border: 1px solid rgba(94,226,160,0.18); }
.sidebar-foot { margin-top: auto; padding-top: 20px; border-top: 1px solid rgba(255,255,255,0.06); }
.sidebar-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
.sidebar-value { margin-top: 6px; font-weight: 600; }
.app-main { min-width: 0; }
.app-topbar { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; padding: 32px 32px 0; }
.app-title { margin-top: 6px; font-size: clamp(1.8rem, 3vw, 2.6rem); }
.app-content { padding: 28px 32px 40px; display: grid; gap: 24px; }
.stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.stat-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px; }
.stat-value { margin-top: 8px; font-size: 1.8rem; font-weight: 700; }
.stat-note { margin-top: 6px; color: var(--muted); font-size: 0.9rem; }
.table-wrap { overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; }
.data-table th, .data-table td { padding: 14px 18px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 0.94rem; }
.data-table th { color: var(--muted); font-weight: 600; font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.06em; }
.data-table tr:last-child td { border-bottom: 0; }
.pill { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; background: rgba(255,255,255,0.06); color: var(--muted); font-size: 0.8rem; font-weight: 600; }
.pill-ok { background: rgba(94,226,160,0.12); color: var(--accent); }
@media (max-width: 900px) {
  .app-shell { grid-template-columns: 1fr; }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--line); }
  .stats { grid-template-columns: 1fr; }
  .app-topbar { flex-direction: column; padding: 24px 20px 0; }
  .app-content { padding: 24px 20px 32px; }
}
`;

async function scaffoldWebUiHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = scaffoldArgsSchema.parse(args ?? {});
  const requested = parsed.path === undefined || parsed.path.trim() === "" ? "." : parsed.path.trim();
  const dir = requested === "." ? sandboxRoot : resolveInsideSandbox(sandboxRoot, requested);
  if (dir === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  const appName = (parsed.name ?? "New App").trim() || "New App";
  const force = parsed.force === true;
  const variant = parsed.variant === "dashboard" ? "dashboard" : "landing";
  const includeDesignSystem = parsed.includeDesignSystem !== false;
  await mkdir(dir, { recursive: true });

  const files: Array<{ file: string; label: string; content: string }> = [
    { file: path.join(dir, "index.html"), label: "index.html", content: starterIndexHtml(appName, variant) },
    { file: path.join(dir, "styles.css"), label: "styles.css", content: STARTER_STYLES },
  ];
  if (includeDesignSystem) {
    await mkdir(path.join(dir, "design"), { recursive: true });
    files.push({ file: path.join(dir, "design", "tokens.json"), label: "design/tokens.json", content: starterDesignTokens(appName) });
    files.push({ file: path.join(dir, "design", "DESIGN.md"), label: "design/DESIGN.md", content: starterDesignMd(appName) });
  }

  const created: string[] = [];
  const skipped: string[] = [];
  for (const entry of files) {
    const exists = await readFile(entry.file, "utf8").then(() => true).catch(() => false);
    if (exists && !force) { skipped.push(entry.label); continue; }
    await writeFile(entry.file, entry.content, "utf8");
    created.push(entry.label);
  }
  const parts = [];
  if (created.length > 0) parts.push(`created: ${created.join(", ")}`);
  if (skipped.length > 0) parts.push(`skipped existing (use force:true to overwrite): ${skipped.join(", ")}`);
  return { ok: true, result: truncate(parts.join("\n") || "nothing to do") };
}

async function designAuditHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = auditArgsSchema.parse(args ?? {});
  const requested = parsed.path === undefined || parsed.path.trim() === "" ? "design" : parsed.path;
  const target = resolveInsideSandbox(sandboxRoot, requested);
  if (target === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  // runDesignChecks never throws for load/validation problems — they come
  // back as A8-DS-001 fail findings so the model can repair the bundle.
  const result = await runDesignChecks(target);
  return { ok: result.ok, result: truncate(formatFindings(result)) };
}

async function canonAuditHandler(args: unknown, sandboxRoot: string): Promise<ToolOutcome> {
  const parsed = canonAuditArgsSchema.parse(args ?? {});
  const requested = parsed.path?.trim() ?? "";
  const target = requested === "" || requested === "."
    ? sandboxRoot
    : resolveInsideSandbox(sandboxRoot, requested);
  if (target === null) return { ok: false, result: "Error: path escapes the project sandbox." };
  const result = await auditProject(target, { strict: parsed.strict ?? false });
  return { ok: result.ok, result: truncate(formatCanonFindings(result)) };
}

const toolHandlers: Record<string, ToolHandler> = {
  update_plan: updatePlanHandler,
  list_files: listFilesHandler,
  read_file: readFileHandler,
  write_file: writeFileHandler,
  scaffold_web_ui: scaffoldWebUiHandler,
  design_audit: designAuditHandler,
  canon_audit: canonAuditHandler,
};

/** Execute one tool call. Never throws: failures are data for the model. */
export async function executeTool(
  name: string,
  argumentsJson: string,
  sandboxRoot: string,
): Promise<ToolOutcome> {
  let parsedArguments: unknown;
  try {
    parsedArguments = JSON.parse(argumentsJson);
  } catch {
    return { ok: false, result: "Error: tool arguments were not valid JSON." };
  }

  const handler = toolHandlers[name];
  if (handler === undefined) {
    return { ok: false, result: `Error: unknown tool "${name}".` };
  }
  try {
    return await handler(parsedArguments, sandboxRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : "tool failed";
    if (error instanceof z.ZodError) {
      return { ok: false, result: `Error: invalid tool arguments: ${error.issues[0]?.message ?? message}` };
    }
    return { ok: false, result: `Error: ${message}` };
  }
}
