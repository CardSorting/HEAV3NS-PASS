import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  scanContent,
  scanFiles,
  computeHealthScore,
  sessionStart,
  sessionClose,
  claimTarget,
  releaseTarget,
  workBegin,
  workComplete,
  recordFact,
  reconcileTargets,
  getContextBrief,
  settleTargets,
  finalizeTargets,
} from "../src/index.mjs";

test("scoring anti-dilution: 100 clean files CANNOT hide 1 broken checkout page", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-score-pad-"));
  try {
    const files = [];
    for (let i = 0; i < 100; i++) {
      const f = path.join(tmp, `clean-${i}.html`);
      fs.writeFileSync(f, `<!DOCTYPE html><html lang="en"><body><main><h1>Page ${i}</h1></main></body></html>`);
      files.push(f);
    }
    const broken = path.join(tmp, "checkout.html");
    fs.writeFileSync(
      broken,
      `<html>
<head><meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<style>button:focus{outline:none;}</style></head>
<body>
  <div class="bg-slate-100 text-slate-400">Price</div>
  <img src="" />
  <div onClick="pay()">Pay Now</div>
  <input type="text" placeholder="Card" />
</body></html>`
    );
    files.push(broken);

    const res = scanFiles(files, { cwd: tmp });
    assert.ok(res.health.score <= 62, `Broken checkout padded by 100 clean files scored ${res.health.score} (expected <= 62)`);
    assert.ok(res.health.cappedBy.length >= 1, "Expected explicit ceiling cap explanation");
    assert.equal(res.health.hotspots[0].file, "checkout.html");
    assert.ok(res.health.pillars.a11y < 100);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scoring pillars & log-saturation: repeated advisories don't zero out score, while 1 a11y error hard-caps <= 74", () => {
  // 20 repeated advisories (hard-offset-shadow) -> should decay gracefully, NOT crash to 0, and a11y stays 100
  const repeatedAdv = Array.from({ length: 20 }, (_, i) => `.b${i} { box-shadow: 4px 4px 0 #000; }`).join("\n");
  const advScan = scanContent(repeatedAdv, "adv.css");
  const advHealth = computeHealthScore(advScan.findings, {
    fileCount: 1,
    fileResults: [{ relFile: "adv.css", lineCount: 20, findings: advScan.findings }],
    totalLines: 20,
  });
  assert.ok(advHealth.score > 50 && advHealth.score < 98, `Expected smooth non-zero score, got ${advHealth.score}`);
  assert.equal(advHealth.pillars.a11y, 100);

  // Single missing-alt-text a11y error -> hard-capped <= 74 (C max)
  const a11yScan = scanContent(`<html lang="en"><body><img src="/logo.png" /></body></html>`, "a11y.html");
  const a11yHealth = computeHealthScore(a11yScan.findings, {
    fileCount: 1,
    fileResults: [{ relFile: "a11y.html", lineCount: 50, findings: a11yScan.findings }],
    totalLines: 50,
  });
  assert.ok(a11yHealth.score <= 74, `Expected a11y error cap <= 74, got ${a11yHealth.score}`);
  assert.ok(a11yHealth.cappedBy.some((r) => r.includes("cap 74")));
});

test("scoring waiver-gaming defense: blanket wildcard waivers penalize score and lower confidence", () => {
  const gamed = `/* heav3ns-disable */\n/* heav3ns-disable */\nbody { font-family: 'Inter', sans-serif; }`;
  const scan = scanContent(gamed, "gamed.css");
  const health = computeHealthScore(scan.findings, {
    fileCount: 1,
    fileResults: [{ relFile: "gamed.css", lineCount: 10, findings: scan.findings }],
    totalLines: 10,
    suppressedCount: scan.suppressedCount,
    blanketWaivers: scan.blanketWaivers,
  });
  assert.ok(health.score < 100, `Blanket waiver should not achieve 100, got ${health.score}`);
  assert.equal(health.confidence, "low");
});

test("vector-watermark pagination: truncated context briefs NEVER drop unread deltas and NEVER duplicate", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-vec-ack-"));
  try {
    const files = [];
    for (let i = 0; i < 6; i++) {
      const f = path.join(tmp, `screen-${i}.html`);
      fs.writeFileSync(f, `<html><body><div onClick="go()" tabindex="5">Supercharge ${i}</div><img src="" /></body></html>`);
      files.push(f);
    }

    const s = sessionStart(tmp, { agent: "pager" });
    reconcileTargets(tmp, files, { sessionId: s.sessionId });

    const seen = [];
    let pages = 0;
    while (pages < 10) {
      const brief = getContextBrief(tmp, { sessionId: s.sessionId, maxBytes: 1200 });
      pages++;
      for (const d of brief.deltas) seen.push(d.target);
      if (brief.remainingDeltas === 0) break;
    }

    // Every single one of the 6 files delivered exactly ONCE across pages — zero drops, zero duplicates!
    assert.equal(seen.length, 6, `Expected 6 unique deltas across pages, got ${seen.length}: ${seen.join(", ")}`);
    assert.equal(new Set(seen).size, 6);
    assert.ok(pages >= 2, `Expected multi-page pagination, got ${pages} page(s)`);

    // Subsequent call emits 0 deltas
    const emptyBrief = getContextBrief(tmp, { sessionId: s.sessionId, maxBytes: 4096 });
    assert.equal(emptyBrief.deltas.length, 0);
    assert.equal(emptyBrief.remainingDeltas, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fencing tokens: stale fenceToken rejected on settle and release (defeats split-brain)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-fence-"));
  try {
    const file = path.join(tmp, "app.html");
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><main><h1>OK</h1></main></body></html>`);

    const a = sessionStart(tmp, { agent: "agent-a" });
    const c1 = claimTarget(tmp, { sessionId: a.sessionId, target: "app.html" });
    assert.equal(c1.ok, true);
    assert.equal(c1.fenceToken, 1);

    // Release and re-claim -> monotonic fenceToken increments to 2
    assert.equal(releaseTarget(tmp, { sessionId: a.sessionId, target: "app.html", fenceToken: 1 }).ok, true);
    const c2 = claimTarget(tmp, { sessionId: a.sessionId, target: "app.html" });
    assert.equal(c2.fenceToken, 2);

    // Stale fenceToken=1 MUST be rejected by release AND settle!
    const staleRel = releaseTarget(tmp, { sessionId: a.sessionId, target: "app.html", fenceToken: 1 });
    assert.equal(staleRel.ok, false);
    assert.equal(staleRel.code, "STALE_FENCE_TOKEN");

    const staleSettle = settleTargets(tmp, [file], { sessionId: a.sessionId, fenceToken: 1 });
    assert.equal(staleSettle.ok, false);
    assert.equal(staleSettle.rejected[0].code, "STALE_FENCE_TOKEN");

    // Current fenceToken=2 succeeds cleanly
    const goodSettle = settleTargets(tmp, [file], { sessionId: a.sessionId, fenceToken: 2 });
    assert.equal(goodSettle.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("tombstone reconciliation: deleted tracked files transition cleanly to deleted and drop claims", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-tombstone-"));
  try {
    const file = path.join(tmp, "ephemeral.html");
    fs.writeFileSync(file, `<html><body><img src="" /></body></html>`);
    const s = sessionStart(tmp, { agent: "cleaner" });

    claimTarget(tmp, { sessionId: s.sessionId, target: "ephemeral.html" });
    reconcileTargets(tmp, [file], { sessionId: s.sessionId });

    fs.unlinkSync(file);
    const rec = reconcileTargets(tmp, [], { sessionId: s.sessionId, pruneDeleted: true });
    assert.equal(rec.deletedCount, 1);
    assert.equal(rec.results[0].action, "deleted");
    assert.equal(rec.results[0].status, "deleted");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("shared facts: detects cross-session conflicts and supports explicit superseding + brief sync", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-facts-"));
  try {
    const a = sessionStart(tmp, { agent: "architect" });
    const b = sessionStart(tmp, { agent: "reviewer" });

    const f1 = recordFact(tmp, { sessionId: a.sessionId, key: "palette", value: "oklch-slate-vermilion" });
    assert.equal(f1.ok, true);

    // Session B overwriting without supersedes -> FACT_CONFLICT!
    const conflict = recordFact(tmp, { sessionId: b.sessionId, key: "palette", value: "warm-cream" });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, "FACT_CONFLICT");

    // Explicit supersede with prior valueHash -> succeeds!
    const sup = recordFact(tmp, {
      sessionId: b.sessionId,
      key: "palette",
      value: "mineral-stone-cobalt",
      supersedes: f1.fact.valueHash,
    });
    assert.equal(sup.ok, true);
    assert.equal(sup.code, "FACT_SUPERSEDED");

    // Session A receives the updated fact in its bounded context brief
    const briefA = getContextBrief(tmp, { sessionId: a.sessionId });
    assert.equal(briefA.facts.length, 1);
    assert.equal(briefA.facts[0].value, "mineral-stone-cobalt");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("idempotent work-unit deduplication: prevents duplicate/triple audits until file hash changes", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-work-"));
  try {
    const file = path.join(tmp, "hero.html");
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><h1>Hero</h1></body></html>`);

    const a = sessionStart(tmp, { agent: "auditor-1" });
    const b = sessionStart(tmp, { agent: "auditor-2" });
    const c = sessionStart(tmp, { agent: "auditor-3" });

    // A starts audit
    const wA = workBegin(tmp, { sessionId: a.sessionId, kind: "audit", target: "hero.html" });
    assert.equal(wA.ok, true);

    // B attempts identical audit while A is active -> WORK_IN_PROGRESS
    const wB = workBegin(tmp, { sessionId: b.sessionId, kind: "audit", target: "hero.html" });
    assert.equal(wB.ok, false);
    assert.equal(wB.code, "WORK_IN_PROGRESS");

    // A completes audit with summary
    assert.equal(workComplete(tmp, { sessionId: a.sessionId, taskKey: wA.taskKey, summary: "Score 100/100" }).ok, true);

    // C attempts identical audit on unchanged file -> WORK_ALREADY_DONE with A's cached summary!
    const wC = workBegin(tmp, { sessionId: c.sessionId, kind: "audit", target: "hero.html" });
    assert.equal(wC.ok, false);
    assert.equal(wC.code, "WORK_ALREADY_DONE");
    assert.equal(wC.summary, "Score 100/100");

    // File mutates -> new fileHash -> C's audit is allowed!
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><h1>Hero v2</h1></body></html>`);
    const wC2 = workBegin(tmp, { sessionId: c.sessionId, kind: "audit", target: "hero.html" });
    assert.equal(wC2.ok, true);
    assert.equal(wC2.code, "WORK_STARTED");
    sessionClose(tmp, { sessionId: c.sessionId });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pre-append ledger integrity: finalize refuses to append onto a tampered ledger chain", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-corrupt-"));
  try {
    const f1 = path.join(tmp, "one.html");
    const f2 = path.join(tmp, "two.html");
    fs.writeFileSync(f1, `<!DOCTYPE html><html lang="en"><body><h1>1</h1></body></html>`);
    fs.writeFileSync(f2, `<!DOCTYPE html><html lang="en"><body><h1>2</h1></body></html>`);

    const s = sessionStart(tmp, { agent: "finisher" });
    assert.equal(settleTargets(tmp, [f1], { sessionId: s.sessionId }).ok, true);
    assert.equal(finalizeTargets(tmp, [f1], { sessionId: s.sessionId }).ok, true);

    // Tamper with ledger.jsonl out-of-band
    const ledgerPath = path.join(tmp, ".heav3ns", "ledger.jsonl");
    fs.writeFileSync(ledgerPath, fs.readFileSync(ledgerPath, "utf8").replace("finisher", "tampered"));

    // Settling f2 and attempting to finalize MUST fail with LEDGER_CORRUPTED!
    assert.equal(settleTargets(tmp, [f2], { sessionId: s.sessionId }).ok, true);
    const fin2 = finalizeTargets(tmp, [f2], { sessionId: s.sessionId });
    assert.equal(fin2.ok, false);
    assert.equal(fin2.code, "LEDGER_CORRUPTED");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
