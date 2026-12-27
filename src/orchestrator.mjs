import path from "node:path";
import {
  reconcileTargets,
  sessionList,
  sessionStart,
  claimBatch,
  releaseTarget,
  settleTargets,
  finalizeTargets,
} from "./bridge.mjs";
import { scanFiles } from "./engine.mjs";
import { computeHealthScore, scoreSingleFile, compareScores } from "./scoring.mjs";

/**
 * Multi-Agent Disjoint-Shard Orchestrator (Pass 5):
 * 1. Reconciles live workspace state with exact LOC + waiver metadata parity.
 * 2. Excludes unchanged finalized targets and targets leased by other active sessions.
 * 3. Computes 5-pillar health score & counterfactual ROI ranking (`topRemediationImpact`).
 * 4. Partitions actionable targets across `maxWorkers` via LPT load balancing into strictly
 *    DISJOINT shards (P_i ∩ P_j = ∅).
 * 5. When `reserve: true`, atomically creates worker sessions and acquires exclusive fenced
 *    leases (`claimBatch`) on every shard's targets so concurrent coordinators NEVER double-assign!
 */
export function orchestratePlan(
  cwd,
  files,
  { sessionId = null, maxWorkers = 3, reserve = false, config = {}, designTokens = null } = {}
) {
  const reconciled = reconcileTargets(cwd, files, { sessionId, config, designTokens });
  const bridge = sessionList(cwd);

  const claimedByOther = new Map();
  for (const c of bridge.claims) {
    if (!sessionId || c.sessionId !== sessionId) {
      claimedByOther.set(c.target, c);
    }
  }

  const skippedFinalized = [];
  const skippedClaimed = [];
  const skippedClean = [];
  const actionable = [];
  const allFindings = [];
  const fileResults = [];
  let totalLines = 0;
  let totalSuppressed = 0;
  let totalSuppressedErrors = 0;
  let totalBlanketWaivers = 0;
  let totalUnusedIgnores = 0;

  for (const r of reconciled.results) {
    if (r.status === "deleted") continue;
    const findings = [...(r.delta.added || []), ...(r.delta.persisting || [])];
    const normalized = findings.map((f) => ({ ...f, relFile: r.target, file: r.target }));
    const lineCount = r.lineCount || 80;

    allFindings.push(...normalized);
    fileResults.push({ relFile: r.target, lineCount, findings: normalized });
    totalLines += lineCount;
    totalSuppressed += r.suppressedCount || 0;
    totalSuppressedErrors += r.suppressedErrors || 0;
    totalBlanketWaivers += r.blanketWaivers || 0;
    totalUnusedIgnores += r.unusedIgnoresCount || 0;

    if (r.status === "finalized" && r.action === "cached") {
      skippedFinalized.push(r.target);
      continue;
    }

    if (claimedByOther.has(r.target)) {
      const owner = claimedByOther.get(r.target);
      skippedClaimed.push({ target: r.target, owner: owner.sessionId, agent: owner.agent, fenceToken: owner.fenceToken });
      continue;
    }

    const errors = normalized.filter((f) => f.severity === "error").length;
    const warnings = normalized.filter((f) => f.severity === "warning").length;
    const advisories = normalized.filter((f) => f.severity === "advisory").length;

    if (errors === 0 && warnings === 0 && advisories === 0) {
      skippedClean.push(r.target);
      continue;
    }

    const fileScore = scoreSingleFile(normalized, lineCount, {
      hasDesignTokens: Boolean(designTokens && designTokens.hasTokens),
    });
    const loadWeight = errors * 10 + warnings * 4 + advisories * 1;
    actionable.push({
      target: r.target,
      fileScore,
      lineCount,
      errors,
      warnings,
      advisories,
      loadWeight,
      fixableCount: normalized.filter((f) => f.fixable).length,
      topRules: [...new Set(normalized.map((f) => f.ruleId))].slice(0, 4),
    });
  }

  actionable.sort(
    (a, b) => b.errors - a.errors || a.fileScore - b.fileScore || b.loadWeight - a.loadWeight || a.target.localeCompare(b.target)
  );

  const workerCount = Math.max(1, Math.min(maxWorkers, Math.max(1, actionable.length)));
  const shards = Array.from({ length: workerCount }, (_, idx) => ({
    workerId: `worker-${idx + 1}`,
    workerSessionId: null,
    reserved: false,
    totalLoad: 0,
    totalErrors: 0,
    totalWarnings: 0,
    targets: [],
  }));

  for (const item of actionable) {
    shards.sort((a, b) => a.totalLoad - b.totalLoad || a.workerId.localeCompare(b.workerId));
    const bucket = shards[0];
    bucket.targets.push(item);
    bucket.totalLoad += item.loadWeight;
    bucket.totalErrors += item.errors;
    bucket.totalWarnings += item.warnings;
  }

  shards.sort((a, b) => a.workerId.localeCompare(b.workerId));
  const activeShards = shards.filter((s) => s.targets.length > 0);

  // Atomic pre-reservation: spawn worker session + acquire fenced leases on each shard immediately
  if (reserve && activeShards.length > 0) {
    for (const shard of activeShards) {
      const ws = sessionStart(cwd, { agent: "orchestrator", role: shard.workerId });
      const batch = claimBatch(cwd, {
        sessionId: ws.sessionId,
        targets: shard.targets.map((t) => t.target),
        purpose: `shard:${shard.workerId}`,
      });
      if (batch.ok) {
        shard.workerSessionId = ws.sessionId;
        shard.reserved = true;
        const fenceByTarget = new Map(batch.claims.map((c) => [c.target, c.fenceToken]));
        for (const t of shard.targets) {
          t.fenceToken = fenceByTarget.get(t.target) ?? null;
        }
      }
    }
  }

  const health = computeHealthScore(allFindings, {
    fileCount: fileResults.length,
    fileResults,
    totalLines,
    suppressedCount: totalSuppressed,
    suppressedErrors: totalSuppressedErrors,
    blanketWaivers: totalBlanketWaivers,
    unusedIgnores: totalUnusedIgnores,
    hasDesignTokens: Boolean(designTokens && designTokens.hasTokens),
  });

  return {
    epoch: reconciled.epoch,
    ledgerHead: bridge.ledgerHead,
    health,
    reconciliation: {
      cacheHits: reconciled.cacheHits,
      scannedCount: reconciled.scannedCount,
      driftReopened: reconciled.driftReopened,
      deletedCount: reconciled.deletedCount,
    },
    skipped: {
      finalized: skippedFinalized,
      claimedByOther: skippedClaimed,
      clean: skippedClean,
    },
    actionableCount: actionable.length,
    shards: activeShards,
  };
}

/**
 * Transactional Single-Command Pass (`executeAtomicPass`):
 * All-or-nothing Claim -> Snapshot Before -> Optional Auto-Fix -> Verify Non-Regression ->
 * Fenced Settle -> Config+TOCTOU-Verified Finalize -> Guaranteed Lease Cleanup.
 */
export function executeAtomicPass(
  cwd,
  files,
  { sessionId, fix = false, allowWarnings = false, config = {}, designTokens = null } = {}
) {
  if (!sessionId) throw new Error("executeAtomicPass requires an active sessionId");
  if (!files || files.length === 0) {
    return { ok: false, code: "NO_TARGETS", errors: ["No scannable files provided"] };
  }

  // 1. All-or-nothing batch lease acquisition (zero partial locks!)
  const claimed = claimBatch(cwd, { sessionId, targets: files, purpose: fix ? "atomic-fix-pass" : "atomic-pass" });
  if (!claimed.ok) {
    return { ok: false, code: claimed.code, conflicts: claimed.conflicts };
  }

  const fenceByTarget = new Map(claimed.claims.map((c) => [c.target, c.fenceToken]));
  const absFiles = claimed.claims.map((c) => path.resolve(cwd, c.target));

  try {
    // 2. Capture before-health snapshot
    const beforeScan = scanFiles(absFiles, { cwd, config, designTokens, fix: false });

    // 3. Optionally apply deterministic atomic auto-fixes
    const afterScan = fix
      ? scanFiles(absFiles, { cwd, config, designTokens, fix: true })
      : beforeScan;

    // 4. Ratchet non-regression check
    const regression = compareScores(beforeScan.health, afterScan.health);
    if (regression.regressed) {
      return {
        ok: false,
        code: "REGRESSION_DETECTED",
        beforeHealth: beforeScan.health,
        afterHealth: afterScan.health,
        regression,
      };
    }

    // 5. Fenced settlement per target
    const settled = [];
    const rejected = [];
    for (const c of claimed.claims) {
      const res = settleTargets(cwd, [c.target], {
        sessionId,
        config,
        designTokens,
        allowWarnings,
        fenceToken: c.fenceToken,
      });
      if (res.ok) settled.push(...res.settled);
      else rejected.push(...res.rejected);
    }

    if (rejected.length > 0) {
      return {
        ok: false,
        code: "SETTLEMENT_REJECTED",
        fixedCount: afterScan.fixedCount,
        beforeHealth: beforeScan.health,
        afterHealth: afterScan.health,
        regression,
        settled,
        rejected,
      };
    }

    // 6. Cryptographic finality with live fileHash + configHash + ledger integrity gate
    const fin = finalizeTargets(
      cwd,
      claimed.claims.map((c) => c.target),
      { sessionId, config, designTokens }
    );

    if (!fin.ok) {
      return {
        ok: false,
        code: fin.code,
        errors: fin.errors,
        fixedCount: afterScan.fixedCount,
        beforeHealth: beforeScan.health,
        afterHealth: afterScan.health,
        regression,
      };
    }

    return {
      ok: true,
      code: "FINALIZED",
      fixedCount: afterScan.fixedCount,
      beforeHealth: beforeScan.health,
      afterHealth: afterScan.health,
      regression,
      receiptHash: fin.receiptHash,
      epoch: fin.epoch,
      finalized: fin.finalized,
    };
  } finally {
    // Guaranteed cleanup: release any claims still held by this pass (settled targets were already released)
    for (const [target, fenceToken] of fenceByTarget.entries()) {
      try {
        releaseTarget(cwd, { sessionId, target, fenceToken });
      } catch {
        // Already settled/released
      }
    }
  }
}
