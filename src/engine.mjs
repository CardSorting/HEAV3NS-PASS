import fs from "node:fs";
import path from "node:path";
import { ALL_RULES, IMMEDIATE_TIER_RULES } from "./rules/index.mjs";
import { LineIndex, maskComments } from "./scanner.mjs";
import { parseIgnores, applyIgnores } from "./ignores.mjs";
import { sha256, writeFileAtomic } from "./atomic.mjs";
import { computeHealthScore } from "./scoring.mjs";

export { computeHealthScore };

/**
 * Scan a single in-memory source string.
 */
export function scanContent(content, filePath, options = {}) {
  const {
    config = {},
    designTokens = null,
    immediateOnly = false,
    onlyRules = null,
    reportUnusedIgnores = false,
  } = options;

  const ext = path.extname(filePath).toLowerCase();
  const lineIndex = new LineIndex(content);
  const maskedContent = maskComments(content, ext);
  const rawFindings = [];

  const allowValues = (ruleId) => (config.allowValues && config.allowValues[ruleId]) || [];

  for (const rule of ALL_RULES) {
    if (immediateOnly && !IMMEDIATE_TIER_RULES.has(rule.id)) continue;
    if (onlyRules && !onlyRules.has(rule.id)) continue;
    if (rule.appliesTo && !rule.appliesTo.has(ext)) continue;

    const configuredSeverity = config.rules?.[rule.id];
    if (configuredSeverity === "off") continue;
    const severity = configuredSeverity || rule.severity;

    const ctx = {
      content: maskedContent,
      rawContent: content,
      filePath,
      ext,
      lineIndex,
      designTokens,
      allowValues,
      report(partial) {
        const offset = partial.offset ?? 0;
        const length = partial.length ?? 1;
        const pos = lineIndex.offsetToPos(offset);
        const snippet = lineIndex.getLine(pos.line);
        const matchToken = content.slice(offset, Math.min(content.length, offset + length)).trim() || snippet.trim();
        const fingerprint = sha256(`${rule.id}|${path.basename(filePath)}|${matchToken}`).slice(0, 16);
        rawFindings.push({
          fingerprint,
          ruleId: rule.id,
          ruleName: rule.name,
          category: rule.category,
          severity,
          file: filePath,
          line: pos.line,
          column: pos.column,
          offset,
          length,
          message: partial.message || rule.description,
          value: partial.value || null,
          fixable: Boolean(partial.fix),
          fix: partial.fix || null,
          snippet,
        });
      },
    };

    try {
      rule.run(ctx);
    } catch (err) {
      // Never crash the whole scan on a single rule edge case
      rawFindings.push({
        ruleId: "engine-internal",
        ruleName: "Rule execution warning",
        category: "quality",
        severity: "advisory",
        file: filePath,
        line: 1,
        column: 1,
        offset: 0,
        length: 1,
        message: `Rule "${rule.id}" skipped due to parser edge case: ${err.message}`,
        fixable: false,
        fix: null,
        snippet: "",
      });
    }
  }

  // Deduplicate identical (ruleId, line, column) hits
  const seen = new Set();
  const deduped = [];
  for (const f of rawFindings) {
    const key = `${f.ruleId}:${f.line}:${f.column}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(f);
    }
  }

  // Apply inline ignore directives
  const directives = parseIgnores(content);
  const { kept, suppressed, unused } = applyIgnores(deduped, directives);

  if (reportUnusedIgnores) {
    for (const u of unused) {
      kept.push({
        ruleId: "unused-ignore",
        ruleName: "Unused inline ignore directive",
        category: "quality",
        severity: "warning",
        file: filePath,
        line: u.line,
        column: 1,
        offset: 0,
        length: u.raw.length,
        message: `Unused ignore directive (\`${u.raw}\`) suppresses no finding. Remove stale waiver.`,
        fixable: false,
        fix: null,
        snippet: lineIndex.getLine(u.line),
      });
    }
  }

  kept.sort((a, b) => a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId));

  const blanketWaivers = directives.filter((d) => d.rules === null).length;
  const suppressedErrors = suppressed.filter((s) => s.finding.severity === "error").length;

  return {
    file: filePath,
    lineCount: lineIndex.getLineCount(),
    findings: kept,
    suppressedCount: suppressed.length,
    suppressedErrors,
    blanketWaivers,
    unusedIgnores: unused,
  };
}

/**
 * Apply safe, non-overlapping auto-fixes to source content (bottom-up).
 */
export function applyFixes(content, findings) {
  const edits = findings
    .filter((f) => f.fix && Number.isFinite(f.fix.start) && Number.isFinite(f.fix.end))
    .map((f) => f.fix)
    .sort((a, b) => b.start - a.start);

  let updated = content;
  let lastStart = Infinity;
  let applied = 0;

  for (const edit of edits) {
    if (edit.end > lastStart) continue; // skip overlapping edit
    updated = updated.slice(0, edit.start) + edit.replacement + updated.slice(edit.end);
    lastStart = edit.start;
    applied++;
  }

  return { content: updated, applied };
}

/**
 * Scan a list of files on disk, optionally writing safe auto-fixes.
 */
export function scanFiles(files, options = {}) {
  const { fix = false, cwd = process.cwd() } = options;
  const startTime = performance.now();
  const allFindings = [];
  const fileResults = [];
  const readErrors = [];
  let totalSuppressed = 0;
  let totalSuppressedErrors = 0;
  let totalFixed = 0;
  let totalLines = 0;
  let totalBlanketWaivers = 0;
  let totalUnusedIgnores = 0;

  for (const file of files) {
    let content;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch (err) {
      readErrors.push({ path: file, message: `Read failed: ${err.message}` });
      continue;
    }

    // Skip binary files (null byte heuristic in first 4KB)
    if (content.slice(0, 4096).includes("\0")) continue;

    let res = scanContent(content, file, options);

    if (fix && res.findings.some((f) => f.fixable)) {
      const fixed = applyFixes(content, res.findings);
      if (fixed.applied > 0 && fixed.content !== content) {
        writeFileAtomic(file, fixed.content);
        totalFixed += fixed.applied;
        // Re-scan after fix so report reflects post-fix truth
        res = scanContent(fixed.content, file, options);
      }
    }

    const relPath = path.relative(cwd, file) || path.basename(file);
    const normalized = res.findings.map((f) => ({ ...f, relFile: relPath }));
    allFindings.push(...normalized);
    totalSuppressed += res.suppressedCount;
    totalSuppressedErrors += res.suppressedErrors || 0;
    totalLines += res.lineCount;
    totalBlanketWaivers += res.blanketWaivers;
    totalUnusedIgnores += res.unusedIgnores.length;
    fileResults.push({
      file,
      relFile: relPath,
      lineCount: res.lineCount,
      findings: normalized,
      suppressedCount: res.suppressedCount,
    });
  }

  const bySeverity = { error: 0, warning: 0, advisory: 0 };
  const byCategory = { slop: 0, quality: 0, a11y: 0, motion: 0, tokens: 0 };
  for (const f of allFindings) {
    bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    byCategory[f.category] = (byCategory[f.category] || 0) + 1;
  }

  const health = computeHealthScore(allFindings, {
    fileCount: files.length,
    fileResults,
    totalLines,
    suppressedCount: totalSuppressed,
    suppressedErrors: totalSuppressedErrors,
    blanketWaivers: totalBlanketWaivers,
    unusedIgnores: totalUnusedIgnores,
    hasDesignTokens: Boolean(options.designTokens && options.designTokens.hasTokens),
  });
  const durationMs = Math.round((performance.now() - startTime) * 10) / 10;

  return {
    filesScanned: files.length,
    findings: allFindings,
    fileResults,
    readErrors,
    suppressedCount: totalSuppressed,
    fixedCount: totalFixed,
    bySeverity,
    byCategory,
    health,
    durationMs,
  };
}
