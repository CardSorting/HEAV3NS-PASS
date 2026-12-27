import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadDesignTokens } from "./config.mjs";
import { collectFiles } from "./scanner.mjs";
import { scanFiles } from "./engine.mjs";
import { verifyLedger, sessionList } from "./bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = path.resolve(__dirname, "..", "skill");

/**
 * Auto-detect project stack (framework, package manager, platform).
 */
export function detectProjectStack(cwd) {
  const info = {
    platform: "web",
    framework: "html/css",
    packageManager: "npm",
    hasTailwind: false,
    hasTypeScript: fs.existsSync(path.join(cwd, "tsconfig.json")),
  };

  if (fs.existsSync(path.join(cwd, "bun.lock")) || fs.existsSync(path.join(cwd, "bun.lockb"))) {
    info.packageManager = "bun";
  } else if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) {
    info.packageManager = "pnpm";
  } else if (fs.existsSync(path.join(cwd, "yarn.lock"))) {
    info.packageManager = "yarn";
  }

  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next) info.framework = "next";
      else if (deps.astro) info.framework = "astro";
      else if (deps["@sveltejs/kit"] || deps.svelte) info.framework = "svelte";
      else if (deps.nuxt || deps.vue) info.framework = "vue";
      else if (deps.react) info.framework = "react";
      else if (deps.vite) info.framework = "vite";

      if (deps.tailwindcss || deps["@tailwindcss/vite"]) info.hasTailwind = true;
      if (deps["react-native"] || deps.expo) {
        info.platform = "adaptive";
        info.framework = "react-native";
      }
    } catch {
      // ignore malformed package.json
    }
  }

  if (fs.existsSync(path.join(cwd, "pubspec.yaml"))) {
    info.platform = "adaptive";
    info.framework = "flutter";
  } else if (fs.existsSync(path.join(cwd, "Package.swift"))) {
    info.platform = "ios";
    info.framework = "swiftui";
  } else if (fs.existsSync(path.join(cwd, "build.gradle.kts")) || fs.existsSync(path.join(cwd, "build.gradle"))) {
    info.platform = "android";
    info.framework = "compose";
  }

  return info;
}

/**
 * Bootstrap `.heav3ns.json`, `PRODUCT.md`, and `DESIGN.md` cleanly without clobbering existing files.
 */
export function runInit(cwd, { force = false } = {}) {
  const stack = detectProjectStack(cwd);
  const created = [];
  const skipped = [];

  const configPath = path.join(cwd, ".heav3ns.json");
  if (force || !fs.existsSync(configPath)) {
    const defaultCfg = {
      $schema: "https://heav3ns-pass.local/schema.json",
      rules: {},
      allowValues: {
        "overused-font": [],
      },
      ignore: ["dist", "build", "node_modules", ".next"],
      minScore: 80,
    };
    fs.writeFileSync(configPath, JSON.stringify(defaultCfg, null, 2) + "\n", "utf8");
    created.push(".heav3ns.json");
  } else {
    skipped.push(".heav3ns.json");
  }

  const productPath = path.join(cwd, "PRODUCT.md");
  if (force || !fs.existsSync(productPath)) {
    const productMd = `# Product

## Platform
${stack.platform}

## Stack
- Framework: ${stack.framework}
- Tailwind: ${stack.hasTailwind ? "yes" : "no"}
- TypeScript: ${stack.hasTypeScript ? "yes" : "no"}

## Users
<!-- Who uses this interface, in what environment, and what task must they complete? -->

## Product Purpose
<!-- One concrete sentence: what job does this product do? -->

## Brand Voice & Principles
<!-- Direct, specific, grounded in craft. No hedging or generic marketing slogans. -->

## Accessibility & Quality Bar
- WCAG 2.1 AA minimum contrast (4.5:1 body, 3:1 large text).
- Full keyboard navigation with visible \`:focus-visible\` indicators.
- Respect \`prefers-reduced-motion\`.
`;
    fs.writeFileSync(productPath, productMd, "utf8");
    created.push("PRODUCT.md");
  } else {
    skipped.push("PRODUCT.md");
  }

  const designPath = path.join(cwd, "DESIGN.md");
  if (force || !fs.existsSync(designPath)) {
    const designMd = `# Design System

## Surface Mode
<!-- Choose per surface: Persuade | Operate | Read | Experience -->
Operate

## Palette
- Ground: \`#f8f9fb\`
- Surface: \`#ffffff\`
- Ink Primary: \`#0f172a\`
- Ink Muted: \`#475569\`
- Border: \`#cbd5e1\`
- Accent: \`#0f4c81\`

## Typography
- Display Font: \`system-ui\`
- Body Font: \`system-ui\`
- Mono Font: \`ui-monospace\`
- Body Size: \`16px\` (line-height \`1.55\`, measure \`65ch-75ch\`)

## Elevation & Radius
- Card Radius: \`10px\`
- Elevation: declare once (1px border OR directional shadow, never both).
`;
    fs.writeFileSync(designPath, designMd, "utf8");
    created.push("DESIGN.md");
  } else {
    skipped.push("DESIGN.md");
  }

  return { stack, created, skipped };
}

/**
 * Audit workspace health: config validity, PRODUCT.md, DESIGN.md tokens, and stale ignores.
 */
export function runDoctor(cwd) {
  const checks = [];
  const stack = detectProjectStack(cwd);

  // 1. Config check
  let config;
  try {
    config = loadConfig(cwd);
    checks.push({
      status: config.configPath ? "pass" : "warn",
      name: "Configuration",
      detail: config.configPath
        ? `Loaded ${path.relative(cwd, config.configPath)}`
        : "No .heav3ns.json found (using defaults). Run `heav3n init` to create one.",
    });
  } catch (err) {
    checks.push({ status: "fail", name: "Configuration", detail: err.message });
    config = { ignore: [] };
  }

  // 2. PRODUCT.md check
  const hasProduct = fs.existsSync(path.join(cwd, "PRODUCT.md"));
  checks.push({
    status: hasProduct ? "pass" : "warn",
    name: "PRODUCT.md",
    detail: hasProduct ? "Present at workspace root" : "Missing PRODUCT.md — run `heav3n init` to document product truth.",
  });

  // 3. DESIGN.md + token extraction check
  const tokens = loadDesignTokens(cwd, config.designDoc);
  checks.push({
    status: tokens && tokens.hasTokens ? "pass" : tokens ? "warn" : "warn",
    name: "DESIGN.md & Tokens",
    detail: tokens
      ? `Loaded (${tokens.colors.size} colors, ${tokens.fonts.size} fonts, ${tokens.radii.size} radii)`
      : "Missing DESIGN.md — design-system drift rules are inactive.",
  });

  // 4. Stale inline ignores check
  const { files } = collectFiles(["."], { cwd, ignore: config.ignore });
  const sample = files.slice(0, 200);
  const scan = scanFiles(sample, { cwd, config, designTokens: tokens, reportUnusedIgnores: true });
  const unusedCount = scan.findings.filter((f) => f.ruleId === "unused-ignore").length;
  checks.push({
    status: unusedCount === 0 ? "pass" : "warn",
    name: "Inline Ignores",
    detail:
      unusedCount === 0
        ? `No stale ignore directives across ${sample.length} scanned files`
        : `${unusedCount} unused ignore directive(s) found — run \`heav3n check --report-unused-ignores\`.`,
  });

  // 5. Overall workspace health snapshot
  checks.push({
    status: scan.bySeverity.error === 0 ? "pass" : "fail",
    name: "Baseline Quality",
    detail: `${scan.health.score}/100 (${scan.health.grade}) · ${scan.bySeverity.error} errors, ${scan.bySeverity.warning} warnings`,
  });

  // 6. Session Bridge & Finality Ledger integrity
  const ledger = verifyLedger(cwd);
  const bridge = sessionList(cwd);
  const activeSessions = bridge.sessions.filter((s) => s.status === "active").length;
  checks.push({
    status: ledger.ok ? "pass" : "fail",
    name: "Bridge & Ledger",
    detail: ledger.ok
      ? `Chain verified (${ledger.entries} receipts, head ${ledger.headHash.slice(0, 12)}) · ${activeSessions} active session(s), ${bridge.claims.length} claim(s)`
      : `Ledger integrity failure: ${ledger.errors.join("; ")}`,
  });

  return { stack, checks };
}

/**
 * Dynamically assemble a ready-to-use skill file for any AI coding harness
 * from the single canonical `skill/` directory — zero duplicated harness trees!
 */
export function emitHarnessSkill(harness = "universal") {
  const skillMd = fs.readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
  const normalized = harness.toLowerCase();

  const headerMap = {
    claude: `<!-- Generated by heav3ns-pass for Claude Code (.claude/skills/heav3ns-pass/SKILL.md) -->\n`,
    cursor: `<!-- Generated by heav3ns-pass for Cursor (.cursor/rules/heav3ns-pass.mdc) -->\n`,
    codex: `<!-- Generated by heav3ns-pass for Codex (.agents/skills/heav3ns-pass/SKILL.md) -->\n`,
    antigravity: `<!-- Generated by heav3ns-pass for Antigravity (.agent/skills/heav3ns-pass/SKILL.md) -->\n`,
    gemini: `<!-- Generated by heav3ns-pass for Gemini CLI (.gemini/skills/heav3ns-pass/SKILL.md) -->\n`,
    copilot: `<!-- Generated by heav3ns-pass for GitHub Copilot (.github/copilot-instructions.md) -->\n`,
    universal: `<!-- Generated by heav3ns-pass (Universal Agent Skill) -->\n`,
  };

  const prefix = headerMap[normalized] || headerMap.universal;
  return prefix + skillMd;
}
