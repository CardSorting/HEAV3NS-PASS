// Zenith Comprehensive Design Health Scoring Engine (Pass 5)
// Mathematical Properties & Guarantees:
//   1. Five weighted pillars: a11y (30%), quality (25%), slop (20%), motion (15%), tokens (10%).
//      Unconfigured pillars (e.g. tokens without DESIGN.md) receive NO free 100s.
//   2. Per-rule blast-radius calibration (`RULE_BLAST_RADIUS`): critical P0 user-blocking failures
//      weigh strictly heavier than minor errors/advisories.
//   3. Harmonic-blended pillar aggregation (65% weighted arithmetic + 35% weighted harmonic mean).
//   4. Per-rule logarithmic saturation (1 + ln(n)) + sublinear KLOC^0.35 normalization + exp decay.
//   5. Worst-file + CVaR_20 tail coupling: defeats clean-file dilution AND distinguishes widespread
//      multi-file degradation from isolated outliers.
//   6. Hard compliance ceiling caps + suppressed-error shadow risk + surface coverage calibration.
//   7. Counterfactual ROI projections (`topRemediationImpact`) + `compareScores()` regression ratchet.

import path from "node:path";

export const PILLAR_WEIGHTS = {
  a11y: 0.30,
  quality: 0.25,
  slop: 0.20,
  motion: 0.15,
  tokens: 0.10,
};

const SEVERITY_RISK = {
  error: 10.0,
  warning: 3.5,
  advisory: 1.0,
};

const PILLAR_DECAY_K = {
  a11y: 0.14,
  quality: 0.11,
  slop: 0.10,
  motion: 0.11,
  tokens: 0.09,
};

// Explicit blast-radius multipliers for high-impact user-blocking or high-signal craft rules
export const RULE_BLAST_RADIUS = {
  "focus-outline-removed": 1.45,
  "low-contrast": 1.45,
  "zoom-disabled": 1.40,
  "non-semantic-click": 1.35,
  "content-hidden-at-rest": 1.40,
  "broken-image": 1.30,
  "missing-form-label": 1.30,
  "missing-alt-text": 1.25,
  "ai-color-palette": 1.25,
  "overused-font": 1.20,
  "gradient-text": 1.20,
  "side-tab": 1.15,
  "nested-cards": 1.20,
  "transition-all": 1.20,
  "missing-reduced-motion": 1.25,
  "viewport-vh-trap": 1.15,
};

const MARKUP_EXTS = new Set([".html", ".htm", ".jsx", ".tsx", ".vue", ".svelte", ".astro", ".mdx"]);
const STYLE_EXTS = new Set([".css", ".scss", ".sass", ".less"]);

function computePillarRisk(findings) {
  const byRule = new Map();
  for (const f of findings) {
    const entry = byRule.get(f.ruleId) || { count: 0, maxWeight: 0 };
    entry.count += 1;
    const base = SEVERITY_RISK[f.severity] ?? 1.0;
    const blast = RULE_BLAST_RADIUS[f.ruleId] ?? 1.0;
    const w = base * blast;
    if (w > entry.maxWeight) entry.maxWeight = w;
    byRule.set(f.ruleId, entry);
  }
  let risk = 0;
  for (const { count, maxWeight } of byRule.values()) {
    risk += maxWeight * (1 + Math.log(count));
  }
  return risk;
}

function decayScore(risk, kloc, k) {
  if (risk <= 0) return 100;
  const volumeNorm = Math.max(1, Math.pow(Math.max(0.25, kloc), 0.35));
  const raw = 100 * Math.exp(-k * (risk / volumeNorm));
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function combinePillars(pillars, activeWeights) {
  let weightSum = 0;
  for (const w of Object.values(activeWeights)) weightSum += w;
  if (weightSum <= 0) return 100;

  let arith = 0;
  let invSum = 0;
  for (const [pillar, w] of Object.entries(activeWeights)) {
    const nw = w / weightSum;
    const s = pillars[pillar];
    arith += s * nw;
    invSum += nw / Math.max(5, s);
  }
  const harmonic = invSum > 0 ? 1 / invSum : 100;
  return 0.65 * arith + 0.35 * harmonic;
}

function scoreToGradeAndBand(score) {
  if (score >= 97) return { grade: "A+", band: "Zenith" };
  if (score >= 92) return { grade: "A", band: "Excellent" };
  if (score >= 86) return { grade: "B+", band: "Strong" };
  if (score >= 78) return { grade: "B", band: "Good" };
  if (score >= 68) return { grade: "C", band: "Acceptable" };
  if (score >= 55) return { grade: "D", band: "Needs Work" };
  return { grade: "F", band: "Critical" };
}

function inspectSurfaceCoverage(fileResults) {
  let markupFiles = 0;
  let styleFiles = 0;
  let scriptFiles = 0;
  if (Array.isArray(fileResults)) {
    for (const fr of fileResults) {
      const ext = path.extname(fr.relFile || fr.file || "").toLowerCase();
      if (MARKUP_EXTS.has(ext)) markupFiles++;
      else if (STYLE_EXTS.has(ext)) styleFiles++;
      else scriptFiles++;
    }
  }
  return { markupFiles, styleFiles, scriptFiles };
}

export function scoreSingleFile(findings, lineCount = 50, { hasDesignTokens = true } = {}) {
  const kloc = Math.max(0.05, lineCount / 1000);
  const pillars = {};
  const activeWeights = {};

  for (const [pillar, weight] of Object.entries(PILLAR_WEIGHTS)) {
    if (pillar === "tokens" && !hasDesignTokens) continue;
    const pf = findings.filter((f) => f.category === pillar);
    pillars[pillar] = decayScore(computePillarRisk(pf), kloc, PILLAR_DECAY_K[pillar]);
    activeWeights[pillar] = weight;
  }

  let score = Math.round(combinePillars(pillars, activeWeights));
  const errors = findings.filter((f) => f.severity === "error");
  if (errors.length >= 3) score = Math.min(score, 58);
  else if (errors.length >= 1) score = Math.min(score, 74);

  return score;
}

function evaluateCore(findings, meta) {
  const kloc = Math.max(0.05, meta.totalLines / 1000);
  const pillars = {};
  const activeWeights = {};
  const unconfiguredPillars = [];

  for (const [pillar, weight] of Object.entries(PILLAR_WEIGHTS)) {
    if (pillar === "tokens" && meta.hasDesignTokens === false) {
      pillars[pillar] = null;
      unconfiguredPillars.push("tokens");
      continue;
    }
    const pf = findings.filter((f) => f.category === pillar);
    pillars[pillar] = decayScore(computePillarRisk(pf), kloc, PILLAR_DECAY_K[pillar]);
    activeWeights[pillar] = weight;
  }

  const compositePillarScore = combinePillars(pillars, activeWeights);

  let hotspots = [];
  if (Array.isArray(meta.fileResults) && meta.fileResults.length > 0) {
    hotspots = meta.fileResults
      .map((fr) => ({
        file: fr.relFile || fr.file,
        score: scoreSingleFile(fr.findings || [], fr.lineCount || 80, { hasDesignTokens: meta.hasDesignTokens !== false }),
        errors: (fr.findings || []).filter((f) => f.severity === "error").length,
        warnings: (fr.findings || []).filter((f) => f.severity === "warning").length,
      }))
      .sort((a, b) => a.score - b.score || b.errors - a.errors);
  } else if (findings.length > 0) {
    const byFile = new Map();
    for (const f of findings) {
      const k = f.relFile || f.file || "unknown";
      if (!byFile.has(k)) byFile.set(k, []);
      byFile.get(k).push(f);
    }
    hotspots = [...byFile.entries()]
      .map(([file, list]) => ({
        file,
        score: scoreSingleFile(list, 80, { hasDesignTokens: meta.hasDesignTokens !== false }),
        errors: list.filter((f) => f.severity === "error").length,
        warnings: list.filter((f) => f.severity === "warning").length,
      }))
      .sort((a, b) => a.score - b.score || b.errors - a.errors);
  }

  let score = Math.round(compositePillarScore);
  let tailCvar20 = score;
  if (hotspots.length > 0) {
    const worstScore = hotspots[0].score;
    const tailCount = Math.max(1, Math.ceil(hotspots.length * 0.2));
    const tailSlice = hotspots.slice(0, tailCount);
    tailCvar20 = Math.round(tailSlice.reduce((acc, h) => acc + h.score, 0) / tailSlice.length);

    const effectiveTail = 0.5 * worstScore + 0.5 * tailCvar20;
    if (effectiveTail < compositePillarScore) {
      score = Math.round(0.68 * compositePillarScore + 0.32 * effectiveTail);
    }
  }

  // Waiver-gaming defense
  if (meta.blanketWaivers > 0) {
    score = Math.max(0, score - Math.min(18, meta.blanketWaivers * 5));
  }
  if (meta.suppressedErrors > 2) {
    score = Math.max(0, score - Math.min(12, (meta.suppressedErrors - 2) * 3));
  }

  // Hard compliance ceiling caps
  const cappedBy = [];
  const blockingErrors = findings.filter((f) => f.severity === "error");
  const distinctErrorRules = new Set(blockingErrors.map((f) => f.ruleId)).size;
  const a11yErrors = blockingErrors.filter((f) => f.category === "a11y" || f.ruleId === "low-contrast").length;

  if (distinctErrorRules >= 3 || blockingErrors.length >= 5) {
    score = Math.min(score, 62);
    cappedBy.push(`${blockingErrors.length} blocking errors across ${distinctErrorRules} rules (cap 62)`);
  } else if (a11yErrors >= 1) {
    score = Math.min(score, 74);
    cappedBy.push(`${a11yErrors} WCAG/accessibility error(s) (cap 74)`);
  } else if (blockingErrors.length >= 1) {
    score = Math.min(score, 77);
    cappedBy.push(`${blockingErrors.length} blocking error(s) (cap 77)`);
  }

  if (meta.suppressedErrors > 0 && score >= 97) {
    score = 96;
    cappedBy.push(`${meta.suppressedErrors} suppressed blocking error(s) (Zenith A+ excluded)`);
  }

  return { score, pillars, unconfiguredPillars, hotspots, tailCvar20, cappedBy };
}

export function computeHealthScore(findings, fileCountOrMeta = 1) {
  const meta =
    typeof fileCountOrMeta === "number"
      ? {
          fileCount: fileCountOrMeta,
          fileResults: null,
          totalLines: Math.max(50, fileCountOrMeta * 80),
          suppressedCount: 0,
          suppressedErrors: 0,
          blanketWaivers: 0,
          unusedIgnores: 0,
          hasDesignTokens: true,
        }
      : {
          fileCount: fileCountOrMeta?.fileCount ?? fileCountOrMeta?.fileResults?.length ?? 1,
          fileResults: fileCountOrMeta?.fileResults ?? null,
          totalLines: fileCountOrMeta?.totalLines ?? Math.max(50, (fileCountOrMeta?.fileResults?.length ?? 1) * 80),
          suppressedCount: fileCountOrMeta?.suppressedCount ?? 0,
          suppressedErrors: fileCountOrMeta?.suppressedErrors ?? 0,
          blanketWaivers: fileCountOrMeta?.blanketWaivers ?? 0,
          unusedIgnores: fileCountOrMeta?.unusedIgnores ?? 0,
          hasDesignTokens: fileCountOrMeta?.hasDesignTokens ?? true,
        };

  if (meta.fileCount <= 0) {
    return {
      score: 100,
      grade: "A+",
      band: "Clean",
      confidence: "high",
      cappedBy: [],
      unconfiguredPillars: [],
      pillars: { a11y: 100, quality: 100, slop: 100, motion: 100, tokens: 100 },
      hotspots: [],
      topRemediationImpact: [],
      coverage: { markupFiles: 0, styleFiles: 0, scriptFiles: 0 },
      metrics: {
        totalLines: 0,
        defectDensityPerKloc: 0,
        uniqueRulesTriggered: 0,
        tailCvar20: 100,
        suppressedCount: 0,
        suppressedErrors: 0,
        blanketWaivers: 0,
      },
    };
  }

  const core = evaluateCore(findings, meta);
  const { grade, band } = scoreToGradeAndBand(core.score);
  const coverage = inspectSurfaceCoverage(meta.fileResults);

  // Counterfactual ROI ranking
  const uniqueRules = [...new Set(findings.map((f) => f.ruleId))];
  const topRemediationImpact = [];
  if (uniqueRules.length > 0 && core.score < 100) {
    for (const ruleId of uniqueRules) {
      const remaining = findings.filter((f) => f.ruleId !== ruleId);
      const count = findings.length - remaining.length;
      const filteredFileResults = meta.fileResults
        ? meta.fileResults.map((fr) => ({
            ...fr,
            findings: (fr.findings || []).filter((f) => f.ruleId !== ruleId),
          }))
        : null;
      const counterfactual = evaluateCore(remaining, { ...meta, fileResults: filteredFileResults });
      const projectedGain = Math.max(0, counterfactual.score - core.score);
      const sample = findings.find((f) => f.ruleId === ruleId);
      topRemediationImpact.push({
        ruleId,
        severity: sample?.severity || "warning",
        blastRadius: RULE_BLAST_RADIUS[ruleId] ?? 1.0,
        occurrences: count,
        fixable: Boolean(sample?.fixable),
        projectedGain,
        projectedScore: counterfactual.score,
      });
    }
    topRemediationImpact.sort(
      (a, b) =>
        b.projectedGain - a.projectedGain ||
        b.blastRadius - a.blastRadius ||
        (b.severity === "error" ? 1 : 0) - (a.severity === "error" ? 1 : 0) ||
        b.occurrences - a.occurrences
    );
  }

  let confidence = "high";
  if (meta.blanketWaivers >= 2 || meta.suppressedErrors >= 3 || meta.suppressedCount >= 10) {
    confidence = "low";
  } else if (
    meta.blanketWaivers >= 1 ||
    meta.suppressedErrors >= 1 ||
    meta.suppressedCount >= 4 ||
    meta.unusedIgnores > 0 ||
    core.unconfiguredPillars.length > 0
  ) {
    confidence = "medium";
  }

  const kloc = Math.max(0.05, meta.totalLines / 1000);
  const defectDensityPerKloc = Math.round((findings.length / kloc) * 10) / 10;

  return {
    score: core.score,
    grade,
    band: core.cappedBy.length > 0 ? `${band} (capped)` : band,
    confidence,
    cappedBy: core.cappedBy,
    unconfiguredPillars: core.unconfiguredPillars,
    pillars: core.pillars,
    hotspots: core.hotspots.filter((h) => h.score < 100).slice(0, 5),
    topRemediationImpact: topRemediationImpact.slice(0, 5),
    coverage,
    metrics: {
      totalLines: meta.totalLines,
      defectDensityPerKloc,
      uniqueRulesTriggered: uniqueRules.length,
      tailCvar20: core.tailCvar20,
      suppressedCount: meta.suppressedCount,
      suppressedErrors: meta.suppressedErrors,
      blanketWaivers: meta.blanketWaivers,
    },
  };
}

/**
 * Ratchet / Non-Regression Comparator ("Clean as You Code"):
 * Compares a `before` health scorecard against an `after` scorecard and detects overall or
 * per-pillar regressions deterministically.
 */
export function compareScores(before, after) {
  const scoreDelta = (after?.score ?? 100) - (before?.score ?? 100);
  const pillarDeltas = {};
  const regressedPillars = [];

  for (const pillar of Object.keys(PILLAR_WEIGHTS)) {
    const bVal = before?.pillars?.[pillar];
    const aVal = after?.pillars?.[pillar];
    if (bVal == null || aVal == null) {
      pillarDeltas[pillar] = null;
      continue;
    }
    const delta = aVal - bVal;
    pillarDeltas[pillar] = delta;
    if (delta < 0) regressedPillars.push({ pillar, before: bVal, after: aVal, delta });
  }

  const regressed = scoreDelta < 0 || regressedPillars.length > 0;
  const verdict = regressed ? "regressed" : scoreDelta > 0 ? "improved" : "unchanged";

  return {
    verdict,
    regressed,
    scoreDelta,
    beforeScore: before?.score ?? 100,
    afterScore: after?.score ?? 100,
    pillarDeltas,
    regressedPillars,
  };
}
