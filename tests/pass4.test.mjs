import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  scanContent,
  computeHealthScore,
  withLock,
  parseIgnores,
  sessionStart,
  claimTarget,
  settleTargets,
  finalizeTargets,
  verifyLedger,
  recoverBridge,
  handoffSession,
  orchestratePlan,
} from "../src/index.mjs";

test("Pass 4 scoring: unconfigured tokens pillar gets NO free 100, and counterfactual ROI ranks highest-gain fix", () => {
  const dirty = `<html><body><img src="" /><div class="bg-slate-100 text-slate-400">Low</div><button tabindex="4">Go</button></body></html>`;
  const scan = scanContent(dirty, "app.html");

  const withoutDesign = computeHealthScore(scan.findings, {
    fileCount: 1,
    fileResults: [{ relFile: "app.html", lineCount: 20, findings: scan.findings }],
    totalLines: 20,
    hasDesignTokens: false,
  });

  assert.equal(withoutDesign.pillars.tokens, null);
  assert.deepEqual(withoutDesign.unconfiguredPillars, ["tokens"]);
  assert.ok(withoutDesign.topRemediationImpact.length >= 1, "Expected counterfactual ROI projections");
  assert.ok(withoutDesign.topRemediationImpact[0].projectedScore >= withoutDesign.score);
});

test("Pass 4 scoring: CVaR_20 distinguishes 10 degraded files from 1 degraded file (anti-plateau)", () => {
  const brokenFindings = scanContent(`<html lang="en"><body><div class="rounded-xl border-l-4 border-blue-500 p-4">x</div></body></html>`, "x.html").findings;

  // Repo A: 19 clean + 1 degraded
  const filesA = [
    ...Array.from({ length: 19 }, (_, i) => ({ relFile: `c${i}.html`, lineCount: 80, findings: [] })),
    { relFile: "bad0.html", lineCount: 80, findings: brokenFindings },
  ];
  const scoreA = computeHealthScore(brokenFindings, { fileCount: 20, fileResults: filesA, totalLines: 1600 });

  // Repo B: 10 clean + 10 degraded
  const allB = [];
  const filesB = [];
  for (let i = 0; i < 10; i++) filesB.push({ relFile: `c${i}.html`, lineCount: 80, findings: [] });
  for (let i = 0; i < 10; i++) {
    const f = brokenFindings.map((x) => ({ ...x, relFile: `bad${i}.html` }));
    allB.push(...f);
    filesB.push({ relFile: `bad${i}.html`, lineCount: 80, findings: f });
  }
  const scoreB = computeHealthScore(allB, { fileCount: 20, fileResults: filesB, totalLines: 1600 });

  assert.ok(
    scoreB.metrics.tailCvar20 < scoreA.metrics.tailCvar20,
    `CVaR_20 must penalize 10 degraded files (${scoreB.metrics.tailCvar20}) worse than 1 (${scoreA.metrics.tailCvar20})`
  );
  assert.ok(scoreB.score < scoreA.score, `Repo B (${scoreB.score}) must score strictly lower than Repo A (${scoreA.score})`);
});

test("Pass 4 scoring: suppressed blocking errors cannot earn A+ Zenith and penalize excessive error waivers", () => {
  const waived = computeHealthScore([], {
    fileCount: 1,
    totalLines: 100,
    suppressedCount: 5,
    suppressedErrors: 5,
    blanketWaivers: 0,
  });
  assert.ok(waived.score < 97, `Waiving 5 blocking errors must not achieve A+ Zenith, got ${waived.score}`);
  assert.equal(waived.confidence, "low");
});

test("Pass 4 atomic lock: ownership nonce prevents delayed process from deleting replacement owner's lock", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-nonce-"));
  const lockPath = path.join(tmp, "bridge.lock");
  try {
    withLock(lockPath, () => {
      // Simulate another live process reclaiming and replacing lockPath with its own nonce
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, nonce: "newer-owner-nonce", acquiredAt: Date.now() }));
    });
    // Outer finally MUST NOT have unlinked the newer owner's lockfile!
    assert.equal(fs.existsSync(lockPath), true, "Ownership-verified release must preserve newer owner's lockfile");
    const remaining = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    assert.equal(remaining.nonce, "newer-owner-nonce");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 4 ignores: string literals and doc templates never create false-positive ignore directives", () => {
  const code = [
    'const hint = "/* heav3ns-disable-next-line overused-font: example */";',
    "const tpl = `/* heav3ns-disable-next-line ${ruleId}: <reason> */`;",
    "/* heav3ns-disable-next-line gradient-text: intentional brand banner */",
  ].join("\n");
  const parsed = parseIgnores(code);
  assert.equal(parsed.length, 1, `Expected only 1 real comment directive, got ${parsed.length}`);
  assert.equal(parsed[0].line, 3);
});

test("Pass 4 WAL crash recovery: replays committed ledger tail into stale bridge.json, refuses tampered ledger", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-wal-"));
  try {
    const f1 = path.join(tmp, "a.html");
    const f2 = path.join(tmp, "b.html");
    fs.writeFileSync(f1, `<!DOCTYPE html><html lang="en"><body><h1>A</h1></body></html>`);
    fs.writeFileSync(f2, `<!DOCTYPE html><html lang="en"><body><h1>B</h1></body></html>`);

    const s = sessionStart(tmp, { agent: "finisher" });
    assert.equal(settleTargets(tmp, [f1], { sessionId: s.sessionId }).ok, true);
    assert.equal(finalizeTargets(tmp, [f1], { sessionId: s.sessionId }).ok, true);

    // Snapshot bridge.json BEFORE second finalize to simulate a crash right after ledger append
    const statePath = path.join(tmp, ".heav3ns", "bridge.json");
    const preCrashBridge = fs.readFileSync(statePath, "utf8");

    assert.equal(settleTargets(tmp, [f2], { sessionId: s.sessionId }).ok, true);
    assert.equal(finalizeTargets(tmp, [f2], { sessionId: s.sessionId }).ok, true);

    // Restore stale pre-crash bridge.json while ledger.jsonl has BOTH receipts
    fs.writeFileSync(statePath, preCrashBridge, "utf8");
    assert.equal(verifyLedger(tmp).ok, false, "Pre-recovery mismatch should be detected");

    // Self-healing WAL replay restores exact consistency!
    const rec = recoverBridge(tmp);
    assert.equal(rec.ok, true);
    assert.equal(rec.code, "RECOVERED");
    assert.equal(rec.replayed, 1);
    assert.equal(verifyLedger(tmp).ok, true);

    // Now tamper with ledger -> recoverBridge MUST refuse!
    const ledgerPath = path.join(tmp, ".heav3ns", "ledger.jsonl");
    fs.writeFileSync(ledgerPath, fs.readFileSync(ledgerPath, "utf8").replace("finisher", "evil"));
    const badRec = recoverBridge(tmp);
    assert.equal(badRec.ok, false);
    assert.equal(badRec.code, "LEDGER_TAMPERED");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 4 atomic handoff: transfers leases with fresh monotonic fenceTokens and invalidates old fences", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-handoff-"));
  try {
    const file = path.join(tmp, "modal.html");
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><main><h1>Modal</h1></main></body></html>`);

    const s1 = sessionStart(tmp, { agent: "claude", role: "draft" });
    const s2 = sessionStart(tmp, { agent: "codex", role: "finish" });

    const claim1 = claimTarget(tmp, { sessionId: s1.sessionId, target: "modal.html" });
    assert.equal(claim1.fenceToken, 1);

    const handed = handoffSession(tmp, {
      fromSessionId: s1.sessionId,
      toSessionId: s2.sessionId,
      summary: "Layout complete; ready for final settle",
    });
    assert.equal(handed.ok, true);
    assert.equal(handed.transferred.length, 1);
    assert.equal(handed.transferred[0].fenceToken, 2);

    // Old fenceToken=1 fails; new owner s2 with fenceToken=2 settles cleanly!
    const stale = settleTargets(tmp, [file], { sessionId: s2.sessionId, fenceToken: 1 });
    assert.equal(stale.ok, false);
    assert.equal(stale.rejected[0].code, "STALE_FENCE_TOKEN");

    const ok = settleTargets(tmp, [file], { sessionId: s2.sessionId, fenceToken: 2 });
    assert.equal(ok.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 4 orchestrator: computes strictly disjoint worker shards and excludes finalized + claimed files", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-plan-"));
  try {
    const files = [];
    // 1 finalized file
    const finFile = path.join(tmp, "done.html");
    fs.writeFileSync(finFile, `<!DOCTYPE html><html lang="en"><body><h1>Done</h1></body></html>`);
    files.push(finFile);

    // 1 file claimed by another active agent
    const claimedFile = path.join(tmp, "busy.html");
    fs.writeFileSync(claimedFile, `<html><body><img src="" /></body></html>`);
    files.push(claimedFile);

    // 6 actionable dirty files
    for (let i = 0; i < 6; i++) {
      const f = path.join(tmp, `page-${i}.html`);
      fs.writeFileSync(f, `<html><body><div onClick="x()" tabindex="3">Supercharge ${i}</div><img src="" /></body></html>`);
      files.push(f);
    }

    const other = sessionStart(tmp, { agent: "peer" });
    assert.equal(settleTargets(tmp, [finFile], { sessionId: other.sessionId }).ok, true);
    assert.equal(finalizeTargets(tmp, [finFile], { sessionId: other.sessionId }).ok, true);
    assert.equal(claimTarget(tmp, { sessionId: other.sessionId, target: "busy.html" }).ok, true);

    const coord = sessionStart(tmp, { agent: "coordinator" });
    const plan = orchestratePlan(tmp, files, { sessionId: coord.sessionId, maxWorkers: 3 });

    assert.deepEqual(plan.skipped.finalized, ["done.html"]);
    assert.equal(plan.skipped.claimedByOther.length, 1);
    assert.equal(plan.skipped.claimedByOther[0].target, "busy.html");
    assert.equal(plan.actionableCount, 6);
    assert.equal(plan.shards.length, 3);

    // Verify mathematical disjointness: P_i ∩ P_j = ∅ and union === all 6 actionable files
    const assigned = plan.shards.flatMap((s) => s.targets.map((t) => t.target));
    assert.equal(assigned.length, 6);
    assert.equal(new Set(assigned).size, 6, "Shards MUST be strictly disjoint with zero duplicate targets");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
