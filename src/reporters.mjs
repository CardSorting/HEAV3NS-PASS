import crypto from "node:crypto";
import path from "node:path";
import { ALL_RULES } from "./rules/index.mjs";

const VERSION = "1.0.0";

function makeAnsi(enabled) {
  const wrap = (code) => (str) => (enabled ? `\x1b[${code}m${str}\x1b[0m` : String(str));
  return {
    bold: wrap("1"),
    dim: wrap("2"),
    red: wrap("31"),
    green: wrap("32"),
    yellow: wrap("33"),
    blue: wrap("34"),
    cyan: wrap("36"),
    gray: wrap("90"),
    bgRed: wrap("41;97"),
    bgYellow: wrap("43;30"),
    bgCyan: wrap("46;30"),
  };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Biome/Ruff-inspired rich terminal diagnostic output with code frames and health scorecard.
 */
export function formatTerminal(result, { color = true, quiet = false } = {}) {
  const c = makeAnsi(color);
  const lines = [];

  if (!quiet && result.findings.length > 0) {
    // Group by relative file
    const byFile = new Map();
    for (const f of result.findings) {
      const key = f.relFile || f.file;
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push(f);
    }

    for (const [file, list] of byFile.entries()) {
      lines.push("");
      lines.push(`${c.bold(file)} ${c.dim(`(${list.length} ${list.length === 1 ? "issue" : "issues"})`)}`);
      for (const f of list) {
        const badge =
          f.severity === "error"
            ? c.red("error")
            : f.severity === "warning"
            ? c.yellow("warn ")
            : c.cyan("info ");
        const fixTag = f.fixable ? ` ${c.green("[fixable]")}` : "";
        const loc = c.dim(`${f.line}:${f.column}`);
        lines.push(`  ${loc.padEnd(color ? 18 : 8)} ${badge} ${c.bold(f.ruleId)} ${c.dim(`[${f.category}]`)}${fixTag}`);
        lines.push(`           ${f.message}`);
        if (f.snippet) {
          const trimmed = f.snippet.trimEnd();
          const maxLen = 110;
          const display = trimmed.length > maxLen ? trimmed.slice(0, maxLen) + "…" : trimmed;
          const lineNo = String(f.line).padStart(4, " ");
          lines.push(`     ${c.gray(`${lineNo} │`)} ${display}`);
          const caretOffset = Math.max(0, Math.min(f.column - 1, display.length));
          const caretLen = Math.max(1, Math.min(f.length || 1, Math.max(1, display.length - caretOffset)));
          lines.push(
            `     ${c.gray("     │")} ${" ".repeat(caretOffset)}${
              f.severity === "error" ? c.red("^".repeat(caretLen)) : c.yellow("^".repeat(caretLen))
            }`
          );
        }
      }
    }
  }

  // Summary scorecard
  lines.push("");
  const { score, grade, band, confidence, pillars, cappedBy, hotspots } = result.health;
  const gradeColor = score >= 90 ? c.green : score >= 75 ? c.yellow : c.red;
  const summaryParts = [
    `${c.bold("heav3ns-pass")}`,
    `Health: ${gradeColor(c.bold(`${score}/100 (${grade})`))} ${c.dim(band)}`,
    `Confidence: ${confidence || "high"}`,
    `Files: ${result.filesScanned}`,
    `Time: ${result.durationMs}ms`,
  ];
  lines.push(summaryParts.join("  ·  "));

  if (pillars) {
    const pLine = Object.entries(pillars)
      .map(([k, v]) => (v == null ? `${k}:${c.dim("n/a")}` : `${k}:${v >= 90 ? c.green(v) : v >= 75 ? c.yellow(v) : c.red(v)}`))
      .join("  ");
    lines.push(`  Pillars: ${pLine}`);
  }
  if (cappedBy && cappedBy.length > 0) {
    lines.push(`  ${c.red("Gate Cap:")} ${cappedBy.join("; ")}`);
  }
  if (result.health.topRemediationImpact && result.health.topRemediationImpact.length > 0) {
    const top = result.health.topRemediationImpact
      .slice(0, 3)
      .map((r) => `${r.ruleId} (+${r.projectedGain}pts, ×${r.occurrences})`)
      .join(" · ");
    lines.push(`  ${c.cyan("Highest-ROI Fixes:")} ${top}`);
  }
  if (hotspots && hotspots.length > 0 && result.filesScanned > 1) {
    const worst = hotspots[0];
    lines.push(`  ${c.dim("Worst hotspot:")} ${worst.file} (${worst.score}/100, ${worst.errors}E/${worst.warnings}W)`);
  }

  const counts = [
    result.bySeverity.error ? c.red(`${result.bySeverity.error} errors`) : c.dim("0 errors"),
    result.bySeverity.warning ? c.yellow(`${result.bySeverity.warning} warnings`) : c.dim("0 warnings"),
    result.bySeverity.advisory ? c.cyan(`${result.bySeverity.advisory} advisory`) : c.dim("0 advisory"),
  ];
  if (result.fixedCount > 0) counts.push(c.green(`${result.fixedCount} fixed`));
  if (result.suppressedCount > 0) counts.push(c.dim(`${result.suppressedCount} ignored`));
  lines.push("  " + counts.join("  ·  "));

  const fixableCount = result.findings.filter((f) => f.fixable).length;
  if (fixableCount > 0) {
    lines.push(
      `  ${c.green("Tip:")} ${fixableCount} ${fixableCount === 1 ? "issue is" : "issues are"} auto-fixable. Run ${c.bold("heav3n check --fix")}`
    );
  } else if (result.findings.length > 0) {
    lines.push(`  ${c.dim("Run")} ${c.bold(`heav3n explain ${result.findings[0].ruleId}`)} ${c.dim("for rationale and fix examples.")}`);
  }

  return lines.join("\n") + "\n";
}

/**
 * Clean machine-readable JSON output.
 */
export function formatJson(result) {
  return (
    JSON.stringify(
      {
        tool: "heav3ns-pass",
        version: VERSION,
        health: result.health,
        summary: {
          filesScanned: result.filesScanned,
          totalFindings: result.findings.length,
          bySeverity: result.bySeverity,
          byCategory: result.byCategory,
          fixedCount: result.fixedCount,
          suppressedCount: result.suppressedCount,
          durationMs: result.durationMs,
        },
        findings: result.findings.map(({ fix, ...rest }) => rest),
        errors: result.readErrors,
      },
      null,
      2
    ) + "\n"
  );
}

/**
 * SARIF 2.1.0 for GitHub Code Scanning.
 */
export function formatSarif(result, { cwd = process.cwd(), env = process.env, executionSuccessful = true } = {}) {
  const workspace = env.GITHUB_WORKSPACE || cwd;
  const levelMap = { error: "error", warning: "warning", advisory: "note" };

  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "heav3ns-pass",
            version: VERSION,
            informationUri: "https://github.com/pbakaus/impeccable",
            rules: ALL_RULES.map((r) => ({
              id: r.id,
              name: r.name,
              shortDescription: { text: r.name },
              fullDescription: { text: r.description },
              defaultConfiguration: { level: levelMap[r.severity] || "warning" },
              properties: { category: r.category, tags: [r.category, "design-quality"] },
            })),
          },
        },
        invocations: [{ executionSuccessful }],
        results: result.findings.map((f) => {
          const rel = path.relative(workspace, f.file);
          const uri = rel.startsWith("..") ? `file://${f.file}` : rel.replace(/\\/g, "/");
          return {
            ruleId: f.ruleId,
            level: levelMap[f.severity] || "warning",
            message: { text: f.message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri },
                  region: { startLine: f.line, startColumn: f.column },
                },
              },
            ],
          };
        }),
      },
    ],
  };

  return JSON.stringify(sarif, null, 2) + "\n";
}

/**
 * GitLab Code Quality report (stable SHA-256 fingerprint).
 */
export function formatGitLab(result, { cwd = process.cwd(), env = process.env } = {}) {
  const base = env.CI_PROJECT_DIR || cwd;
  const sevMap = { error: "major", warning: "minor", advisory: "info" };

  const entries = result.findings.map((f) => {
    const rel = path.relative(base, f.file).replace(/\\/g, "/");
    const fingerprint = crypto
      .createHash("sha256")
      .update(`${f.ruleId}|${rel}|${(f.snippet || "").trim()}`)
      .digest("hex")
      .slice(0, 32);
    return {
      description: `${f.ruleName}: ${f.message}`,
      check_name: f.ruleId,
      fingerprint,
      severity: sevMap[f.severity] || "minor",
      location: {
        path: rel,
        lines: { begin: f.line },
      },
    };
  });

  return JSON.stringify(entries, null, 2) + "\n";
}

/**
 * GitHub Actions workflow annotations.
 */
export function formatGitHubAnnotations(result) {
  const lvlMap = { error: "error", warning: "warning", advisory: "notice" };
  return (
    result.findings
      .map((f) => {
        const lvl = lvlMap[f.severity] || "warning";
        const file = (f.relFile || f.file).replace(/\\/g, "/");
        const msg = f.message.replace(/\r?\n/g, " ");
        return `::${lvl} file=${file},line=${f.line},col=${f.column},title=${f.ruleId}::${msg}`;
      })
      .join("\n") + (result.findings.length ? "\n" : "")
  );
}

/**
 * Self-contained, interactive HTML Design Audit Dashboard.
 * Crafted to pass its own anti-pattern rules (WCAG AA+, zero slop, keyboard accessible).
 */
export function formatHtmlReport(result) {
  const { score, grade, band, confidence = "high", pillars = {}, cappedBy = [] } = result.health;
  const pillarStrip = Object.entries(pillars)
    .map(([k, v]) => `<span><strong>${escapeHtml(k)}</strong>: ${v == null ? "n/a" : `${v}/100`}</span>`)
    .join(" · ");
  const dataJson = JSON.stringify(
    result.findings.map(({ fix, ...rest }) => rest)
  ).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>heav3ns-pass Design Audit Report</title>
<style>
  :root {
    --ground: #f8f9fb;
    --surface: #ffffff;
    --surface-subtle: #f1f5f9;
    --ink: #0f172a;
    --ink-muted: #475569;
    --border: #cbd5e1;
    --accent: #0f4c81;
    --err: #b91c1c;
    --err-bg: #fef2f2;
    --warn: #92400e;
    --warn-bg: #fffbeb;
    --info: #075985;
    --info-bg: #f0f9ff;
    --ok: #166534;
    --ok-bg: #f0fdf4;
    --font-sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background-color: var(--ground);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 16px;
    line-height: 1.55;
    font-variant-numeric: tabular-nums;
  }
  main { max-width: 1120px; margin: 0 auto; padding: 32px 24px 64px; }
  header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 16px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 20px;
    margin-bottom: 28px;
  }
  h1 { font-size: 1.875rem; margin: 0; letter-spacing: -0.02em; }
  .meta { color: var(--ink-muted); font-size: 0.875rem; }
  .score-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 16px;
    margin-bottom: 28px;
  }
  .stat {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 18px 20px;
  }
  .stat-label { font-size: 0.8125rem; color: var(--ink-muted); margin-bottom: 6px; }
  .stat-value { font-size: 1.75rem; font-weight: 700; color: var(--ink); }
  .stat-sub { font-size: 0.8125rem; color: var(--ink-muted); margin-top: 4px; }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 20px;
    align-items: center;
  }
  .controls input, .controls select {
    font: inherit;
    font-size: 0.875rem;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
  }
  .controls input { flex: 1 1 260px; }
  .controls input:focus-visible, .controls select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
  }
  th, td {
    text-align: start;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
    font-size: 0.875rem;
  }
  th { background: var(--surface-subtle); font-weight: 600; color: var(--ink); }
  tr:last-child td { border-bottom: none; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 0.75rem;
    font-weight: 600;
  }
  .sev-error { background: var(--err-bg); color: var(--err); }
  .sev-warning { background: var(--warn-bg); color: var(--warn); }
  .sev-advisory { background: var(--info-bg); color: var(--info); }
  .fix-yes { background: var(--ok-bg); color: var(--ok); margin-inline-start: 6px; }
  code {
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    background: var(--surface-subtle);
    padding: 2px 5px;
    border-radius: 4px;
  }
  .snippet {
    margin-top: 6px;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--ink-muted);
    background: var(--surface-subtle);
    padding: 6px 8px;
    border-radius: 6px;
    overflow-x: auto;
    max-width: 560px;
  }
  .empty {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 36px;
    text-align: center;
    color: var(--ink-muted);
  }
  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; animation: none !important; }
  }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>heav3ns-pass Design Audit</h1>
      <div class="meta">Scanned ${result.filesScanned} files in ${result.durationMs}ms · v${VERSION}</div>
    </div>
    <div class="meta">Generated ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC</div>
  </header>

  <section class="score-strip" aria-label="Audit summary">
    <div class="stat">
      <div class="stat-label">Health Score</div>
      <div class="stat-value">${score}/100 (${escapeHtml(grade)})</div>
      <div class="stat-sub">${escapeHtml(band)} · confidence: ${escapeHtml(confidence)}</div>
    </div>
    <div class="stat">
      <div class="stat-label">Errors (Blocking)</div>
      <div class="stat-value">${result.bySeverity.error}</div>
      <div class="stat-sub">A11y &amp; contrast failures</div>
    </div>
    <div class="stat">
      <div class="stat-label">Warnings</div>
      <div class="stat-value">${result.bySeverity.warning}</div>
      <div class="stat-sub">Slop &amp; structural issues</div>
    </div>
    <div class="stat">
      <div class="stat-label">Advisory</div>
      <div class="stat-value">${result.bySeverity.advisory}</div>
      <div class="stat-sub">Refinement opportunities</div>
    </div>
  </section>

  ${pillarStrip ? `<div class="meta" style="margin-bottom:20px;">Pillars: ${pillarStrip}${cappedBy.length ? ` · <strong>Gate Cap:</strong> ${escapeHtml(cappedBy.join("; "))}` : ""}</div>` : ""}

  <section class="controls" aria-label="Filter findings">
    <label for="q" style="position:absolute;width:1px;height:1px;overflow:hidden;">Search findings</label>
    <input id="q" type="search" placeholder="Filter by file, rule, or message…" />
    <label for="sev" style="position:absolute;width:1px;height:1px;overflow:hidden;">Filter by severity</label>
    <select id="sev">
      <option value="">All severities</option>
      <option value="error">Error</option>
      <option value="warning">Warning</option>
      <option value="advisory">Advisory</option>
    </select>
    <label for="cat" style="position:absolute;width:1px;height:1px;overflow:hidden;">Filter by category</label>
    <select id="cat">
      <option value="">All categories</option>
      <option value="slop">Slop</option>
      <option value="quality">Quality</option>
      <option value="a11y">A11y</option>
      <option value="motion">Motion</option>
      <option value="tokens">Tokens</option>
    </select>
  </section>

  <div id="mount"></div>
</main>
<script>
  const FINDINGS = ${dataJson};
  const mount = document.getElementById("mount");
  const qEl = document.getElementById("q");
  const sevEl = document.getElementById("sev");
  const catEl = document.getElementById("cat");

  function esc(s) {
    return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  }

  function render() {
    const q = qEl.value.trim().toLowerCase();
    const sev = sevEl.value;
    const cat = catEl.value;
    const rows = FINDINGS.filter((f) => {
      if (sev && f.severity !== sev) return false;
      if (cat && f.category !== cat) return false;
      if (q) {
        const hay = (f.relFile + " " + f.ruleId + " " + f.message + " " + (f.snippet || "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (rows.length === 0) {
      mount.innerHTML = '<div class="empty">No matching findings.</div>';
      return;
    }

    const html = [
      '<table><thead><tr><th>Severity</th><th>Rule</th><th>Location</th><th>Details</th></tr></thead><tbody>',
      ...rows.map((f) =>
        '<tr>' +
          '<td><span class="badge sev-' + esc(f.severity) + '">' + esc(f.severity) + '</span>' +
          (f.fixable ? '<span class="badge fix-yes">fixable</span>' : '') + '</td>' +
          '<td><code>' + esc(f.ruleId) + '</code><div class="meta">' + esc(f.category) + '</div></td>' +
          '<td><code>' + esc(f.relFile || f.file) + ':' + f.line + ':' + f.column + '</code></td>' +
          '<td>' + esc(f.message) + (f.snippet ? '<div class="snippet">' + esc(f.snippet.trim()) + '</div>' : '') + '</td>' +
        '</tr>'
      ),
      '</tbody></table>'
    ].join("");
    mount.innerHTML = html;
  }

  qEl.addEventListener("input", render);
  sevEl.addEventListener("change", render);
  catEl.addEventListener("change", render);
  render();
</script>
</body>
</html>
`;
}
