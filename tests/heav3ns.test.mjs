import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import {
  parseColor,
  parseTailwindToken,
  contrastRatio,
  scanContent,
  applyFixes,
  computeHealthScore,
  ALL_RULES,
  formatSarif,
  formatGitLab,
  formatHtmlReport,
  runCli,
} from "../src/index.mjs";

function makeCaptureStream() {
  let buf = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      buf += chunk.toString();
      cb();
    },
  });
  stream.isTTY = false;
  return { stream, text: () => buf };
}

test("color math: parses hex, rgb, hsl, oklch, named, and tailwind tokens accurately", () => {
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor("#0f172a"), { r: 15, g: 23, b: 42, a: 1 });
  assert.deepEqual(parseColor("rgb(15 23 42 / 50%)"), { r: 15, g: 23, b: 42, a: 0.5 });
  assert.deepEqual(parseColor("hsl(0, 100%, 50%)"), { r: 255, g: 0, b: 0, a: 1 });

  const oklchWhite = parseColor("oklch(1 0 0)");
  assert.ok(oklchWhite.r >= 254 && oklchWhite.g >= 254 && oklchWhite.b >= 254);

  const tw = parseTailwindToken("slate-900");
  assert.deepEqual(tw, { r: 15, g: 23, b: 42, a: 1 });

  // Black on white = 21:1
  const ratio = contrastRatio(parseColor("#000000"), parseColor("#ffffff"));
  assert.ok(Math.abs(ratio - 21) < 0.01);

  // Low contrast slate-400 on slate-100 (< 4.5)
  const lowRatio = contrastRatio(parseTailwindToken("slate-400"), parseTailwindToken("slate-100"));
  assert.ok(lowRatio < 4.5);
});

test("slop & quality rules: detects AI slop, low contrast, gray-on-color, and skipped headings", () => {
  const sampleHtml = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <style>
    body { font-family: 'Inter', sans-serif; }
    h1 { letter-spacing: -0.08em; transition: all 200ms cubic-bezier(0.68, -0.55, 0.265, 1.55); }
    .hero { min-height: 100vh; }
    button:focus { outline: none; }
  </style>
</head>
<body>
  <div class="bg-slate-100 text-slate-400">Low contrast copy</div>
  <div class="bg-blue-600 text-gray-300">Gray on colored surface</div>
  <div class="rounded-xl border-l-4 border-blue-500 p-4">Side tab</div>
  <h1 class="bg-clip-text from-purple-500 to-cyan-500">Supercharge your workflow</h1>
  <h3>Skipped h2</h3>
  <img src="https://via.placeholder.com/400x300" />
  <div onClick="save()" tabindex="4">Click me</div>
</body>
</html>`;

  const res = scanContent(sampleHtml, "index.html");
  const ids = new Set(res.findings.map((f) => f.ruleId));

  for (const expected of [
    "missing-lang-attr",
    "zoom-disabled",
    "overused-font",
    "extreme-negative-tracking",
    "transition-all",
    "bounce-easing",
    "viewport-vh-trap",
    "focus-outline-removed",
    "low-contrast",
    "gray-on-color",
    "side-tab",
    "gradient-text",
    "ai-color-palette",
    "marketing-buzzword",
    "skipped-heading",
    "broken-image",
    "missing-alt-text",
    "non-semantic-click",
    "positive-tabindex",
  ]) {
    assert.ok(ids.has(expected), `Expected rule "${expected}" to trigger; got: ${[...ids].join(", ")}`);
  }
});

test("auto-fixer: fixes deterministic issues cleanly and is idempotent", () => {
  const messy = `<html>
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<style>
  .a { letter-spacing: -0.08em; min-height: 100vh; transition: all 200ms cubic-bezier(0.68, -0.55, 0.265, 1.55); }
</style>
<button tabindex="3" class="transition-all">Go</button>
</html>`;

  const first = scanContent(messy, "page.html");
  const { content: fixed, applied } = applyFixes(messy, first.findings);
  assert.ok(applied >= 6, `Expected >= 6 auto-fixes, got ${applied}`);
  assert.ok(fixed.includes('<html lang="en">'));
  assert.ok(!fixed.includes("user-scalable=no"));
  assert.ok(fixed.includes("letter-spacing: -0.03em"));
  assert.ok(fixed.includes("min-height: 100dvh"));
  assert.ok(fixed.includes("cubic-bezier(0.16, 1, 0.3, 1)"));
  assert.ok(fixed.includes('tabindex="0"'));
  assert.ok(fixed.includes("transition-colors"));

  // Second pass should have 0 fixable issues (idempotent)
  const second = scanContent(fixed, "page.html");
  assert.equal(second.findings.filter((f) => f.fixable).length, 0);
});

test("inline ignores: supports heav3ns-disable and impeccable-disable + detects unused ignores", () => {
  const css = `
/* heav3ns-disable-next-line overused-font: brand standard */
body { font-family: 'Inter', sans-serif; }
/* impeccable-disable-next-line gradient-text: stale waiver */
p { color: #0f172a; }
`;
  const res = scanContent(css, "app.css", { reportUnusedIgnores: true });
  assert.equal(res.suppressedCount, 1);
  assert.equal(res.findings.some((f) => f.ruleId === "overused-font"), false);
  assert.equal(res.findings.some((f) => f.ruleId === "unused-ignore"), true);
});

test("DESIGN.md drift rules flag undeclared colors and fonts", () => {
  const tokens = {
    colors: new Set(["#0f172a", "#0f4c81"]),
    fonts: new Set(["instrument sans"]),
    radii: new Set(),
    fontSizes: new Set(),
    hasTokens: true,
  };
  const css = `.card { color: #e11d48; font-family: 'Montserrat', sans-serif; }`;
  const res = scanContent(css, "card.css", { designTokens: tokens });
  const ids = new Set(res.findings.map((f) => f.ruleId));
  assert.ok(ids.has("design-system-color"));
  assert.ok(ids.has("design-system-font"));
});

test("self-audit: generated HTML dashboard passes its own anti-pattern detector cleanly", () => {
  const sampleResult = {
    filesScanned: 1,
    findings: [],
    bySeverity: { error: 0, warning: 0, advisory: 0 },
    byCategory: { slop: 0, quality: 0, a11y: 0, motion: 0, tokens: 0 },
    health: computeHealthScore([], 1),
    durationMs: 4.2,
  };
  const html = formatHtmlReport(sampleResult);
  const selfScan = scanContent(html, "audit.html");
  assert.equal(
    selfScan.findings.filter((f) => f.severity === "error" || f.severity === "warning").length,
    0,
    `HTML report failed self-audit: ${JSON.stringify(selfScan.findings, null, 2)}`
  );
});

test("reporters: SARIF 2.1.0 and GitLab Code Quality produce valid schemas", () => {
  const res = scanContent(`<img src="" />`, "/tmp/test.html");
  const full = {
    filesScanned: 1,
    findings: res.findings.map((f) => ({ ...f, relFile: "test.html" })),
    bySeverity: { error: 2, warning: 0, advisory: 0 },
    byCategory: { slop: 0, quality: 1, a11y: 1, motion: 0, tokens: 0 },
    health: computeHealthScore(res.findings, 1),
    durationMs: 1.5,
    readErrors: [],
    fixedCount: 0,
    suppressedCount: 0,
  };

  const sarif = JSON.parse(formatSarif(full, { cwd: "/tmp" }));
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].tool.driver.rules.length, ALL_RULES.length);
  assert.ok(sarif.runs[0].results.length >= 2);

  const gitlab = JSON.parse(formatGitLab(full, { cwd: "/tmp" }));
  assert.ok(Array.isArray(gitlab) && gitlab.length >= 2);
  assert.ok(gitlab[0].fingerprint.length === 32);
});

test("CLI end-to-end: init, doctor, rules, explain, skill, and check exit codes", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-test-"));
  try {
    const run = async (args) => {
      const out = makeCaptureStream();
      const err = makeCaptureStream();
      const code = await runCli(args, { cwd: tmp, stdout: out.stream, stderr: err.stream, env: {} });
      return { code, stdout: out.text(), stderr: err.text() };
    };

    const initRes = await run(["init"]);
    assert.equal(initRes.code, 0);
    assert.ok(fs.existsSync(path.join(tmp, ".heav3ns.json")));
    assert.ok(fs.existsSync(path.join(tmp, "PRODUCT.md")));
    assert.ok(fs.existsSync(path.join(tmp, "DESIGN.md")));

    const docRes = await run(["doctor"]);
    assert.equal(docRes.code, 0);

    const rulesRes = await run(["rules", "--json"]);
    assert.equal(rulesRes.code, 0);
    assert.equal(JSON.parse(rulesRes.stdout).length, ALL_RULES.length);

    const explainRes = await run(["explain", "low-contrast"]);
    assert.equal(explainRes.code, 0);
    assert.ok(explainRes.stdout.includes("WCAG 2.1 AA"));

    const skillRes = await run(["skill", "--harness", "claude"]);
    assert.equal(skillRes.code, 0);
    assert.ok(skillRes.stdout.includes("Claude Code"));

    // Write a clean file -> exit 0
    const cleanFile = path.join(tmp, "clean.html");
    fs.writeFileSync(
      cleanFile,
      `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Hello</h1><p>Clean UI.</p></main></body></html>`
    );
    const cleanCheck = await run(["check", "clean.html"]);
    assert.equal(cleanCheck.code, 0);

    // Write a dirty file -> exit 2, then --fix cleans fixable issues
    const dirtyFile = path.join(tmp, "dirty.html");
    fs.writeFileSync(dirtyFile, `<html><button tabindex="4">Go</button></html>`);
    const dirtyCheck = await run(["check", "dirty.html"]);
    assert.equal(dirtyCheck.code, 2);

    const fixCheck = await run(["check", "dirty.html", "--fix"]);
    assert.equal(fixCheck.code, 0);

    // Non-existent target exits 1
    const missingCheck = await run(["check", "does-not-exist.html"]);
    assert.equal(missingCheck.code, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("hardening: commented-out code never triggers false positives while URLs remain intact", () => {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <style>
    /* body { font-family: 'Inter', sans-serif; transition: all 200ms; } */
    body { color: #0f172a; background: #ffffff; }
  </style>
</head>
<body>
  <!-- <img src="https://via.placeholder.com/400x300" /> -->
  <!-- <div onClick="x()">Old</div> -->
  <img src="https://via.placeholder.com/200x200" alt="Still caught" />
</body>
</html>`;

  const res = scanContent(html, "comments.html");
  const ids = res.findings.map((f) => f.ruleId);
  assert.equal(ids.includes("overused-font"), false, "Commented CSS should not trigger overused-font");
  assert.equal(ids.includes("transition-all"), false, "Commented CSS should not trigger transition-all");
  assert.equal(ids.includes("non-semantic-click"), false, "Commented HTML should not trigger non-semantic-click");
  assert.equal(ids.filter((id) => id === "broken-image").length, 1, "Only uncommented placeholder img should trigger");
});
