import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import {
  scanFiles,
  compareScores,
  sessionStart,
  sessionClose,
  sessionList,
  claimTarget,
  workBegin,
  workComplete,
  reconcileTargets,
  getContextBrief,
  settleTargets,
  finalizeTargets,
  compactBridge,
  orchestratePlan,
  executeAtomicPass,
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

test("Pass 5 parity: orchestratePlan health score matches scanFiles bit-for-bit on real LOC & waivers", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-parity-"));
  try {
    const f1 = path.join(tmp, "long.html");
    const filler = Array.from({ length: 300 }, (_, i) => `<p>Paragraph line ${i}</p>`).join("\n");
    fs.writeFileSync(
      f1,
      `<!DOCTYPE html><html lang="en"><body><main>\n/* heav3ns-disable */\n${filler}\n<div class="rounded-xl border-l-4 border-blue-500 p-4">x</div>\n</main></body></html>`
    );

    const direct = scanFiles([f1], { cwd: tmp });
    const planned = orchestratePlan(tmp, [f1], { maxWorkers: 2 });

    assert.equal(planned.health.score, direct.health.score, `Plan score ${planned.health.score} !== scanFiles ${direct.health.score}`);
    assert.deepEqual(planned.health.pillars, direct.health.pillars);
    assert.equal(planned.health.metrics.totalLines, direct.health.metrics.totalLines);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 5 atomic shard reservation: second coordinator sees 0 double-assignable targets", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-reserve-"));
  try {
    const files = [];
    for (let i = 0; i < 6; i++) {
      const f = path.join(tmp, `view-${i}.html`);
      fs.writeFileSync(f, `<html><body><button tabindex="4">Btn ${i}</button></body></html>`);
      files.push(f);
    }

    // Coordinator 1 reserves 3 disjoint shards atomically
    const p1 = orchestratePlan(tmp, files, { maxWorkers: 3, reserve: true });
    assert.equal(p1.shards.length, 3);
    assert.ok(p1.shards.every((s) => s.reserved && s.workerSessionId));
    assert.ok(p1.shards.every((s) => s.targets.every((t) => Number.isInteger(t.fenceToken) && t.fenceToken > 0)));

    // Coordinator 2 calls plan 1ms later -> ALL 6 targets are skipped as claimedByOther (0 double work!)
    const p2 = orchestratePlan(tmp, files, { maxWorkers: 3, reserve: true });
    assert.equal(p2.actionableCount, 0);
    assert.equal(p2.shards.length, 0);
    assert.equal(p2.skipped.claimedByOther.length, 6);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 5 finality CONFIG_DRIFT gate: changing DESIGN.md after settlement blocks finalization", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-cfgdrift-"));
  try {
    const css = path.join(tmp, "card.css");
    fs.writeFileSync(css, `.card { color: #e11d48; }\n`);
    const s = sessionStart(tmp, { agent: "finisher" });

    // Settle when no DESIGN.md exists
    assert.equal(settleTargets(tmp, [css], { sessionId: s.sessionId, config: {}, designTokens: null }).ok, true);

    // DESIGN.md introduced later -> finalize with new tokens MUST reject with CONFIG_DRIFT!
    const newTokens = { colors: new Set(["#0f172a"]), fonts: new Set(), radii: new Set(), fontSizes: new Set(), hasTokens: true };
    const fin = finalizeTargets(tmp, [css], { sessionId: s.sessionId, config: {}, designTokens: newTokens });
    assert.equal(fin.ok, false);
    assert.equal(fin.code, "FINALITY_REJECTED");
    assert.ok(fin.errors[0].includes("CONFIG_DRIFT"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 5 transactional atomic pass: all-or-nothing claims, auto-fix -> settle -> finalize, and zero orphan leases", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-pass-"));
  try {
    const fixable = path.join(tmp, "fixable.html");
    const unfixable = path.join(tmp, "broken.html");
    fs.writeFileSync(fixable, `<html><body><button tabindex="4">Go</button></body></html>`);
    fs.writeFileSync(unfixable, `<html lang="en"><body><img src="" /></body></html>`);

    const s1 = sessionStart(tmp, { agent: "pass-runner" });
    const s2 = sessionStart(tmp, { agent: "peer" });

    // 1. Atomic pass with --fix succeeds end-to-end and finalizes into ledger!
    const okPass = executeAtomicPass(tmp, [fixable], { sessionId: s1.sessionId, fix: true });
    assert.equal(okPass.ok, true);
    assert.equal(okPass.code, "FINALIZED");
    assert.equal(okPass.regression.verdict, "improved");
    assert.ok(okPass.receiptHash.length === 64);
    assert.equal(sessionList(tmp).claims.length, 0, "Zero orphan leases after finalized pass");

    // 2. Unfixable file -> rejects settlement AND guarantees zero orphan leases!
    const failPass = executeAtomicPass(tmp, [unfixable], { sessionId: s1.sessionId, fix: true });
    assert.equal(failPass.ok, false);
    assert.equal(failPass.code, "SETTLEMENT_REJECTED");
    assert.equal(sessionList(tmp).claims.length, 0, "Zero orphan leases after rejected pass");

    // 3. Peer claims broken.html -> batch pass on [broken, newFile] acquires ZERO partial claims!
    const f3 = path.join(tmp, "third.html");
    fs.writeFileSync(f3, `<html lang="en"><body><h1>3</h1></body></html>`);
    assert.equal(claimTarget(tmp, { sessionId: s2.sessionId, target: "broken.html" }).ok, true);

    const conflictPass = executeAtomicPass(tmp, [unfixable, f3], { sessionId: s1.sessionId });
    assert.equal(conflictPass.ok, false);
    assert.equal(conflictPass.code, "BATCH_CLAIM_CONFLICT");
    // Only s2's claim on broken.html exists; third.html was NOT partially claimed!
    const claims = sessionList(tmp).claims;
    assert.equal(claims.length, 1);
    assert.equal(claims[0].target, "broken.html");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 5 bounded-state GC (compactBridge): prunes old sessions, superseded work units, and acked tombstones", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-gc-"));
  try {
    // Create and close 12 sessions
    for (let i = 0; i < 12; i++) {
      const s = sessionStart(tmp, { agent: `bot-${i}` });
      sessionClose(tmp, { sessionId: s.sessionId });
    }

    const active = sessionStart(tmp, { agent: "live" });
    const tempFile = path.join(tmp, "temp.html");
    fs.writeFileSync(tempFile, `<html lang="en"><body><h1>V1</h1></body></html>`);

    const w = workBegin(tmp, { sessionId: active.sessionId, kind: "audit", target: "temp.html" });
    workComplete(tmp, { sessionId: active.sessionId, taskKey: w.taskKey, summary: "ok" });
    reconcileTargets(tmp, [tempFile], { sessionId: active.sessionId });

    // Delete file -> tombstone -> active session acknowledges it via context brief
    fs.unlinkSync(tempFile);
    reconcileTargets(tmp, [], { sessionId: active.sessionId, pruneDeleted: true });
    getContextBrief(tmp, { sessionId: active.sessionId });

    const gc = compactBridge(tmp, { retainClosedSessions: 3 });
    assert.equal(gc.prunedSessions, 9);
    assert.equal(gc.prunedWorkUnits, 1);
    assert.equal(gc.prunedTombstones, 1);
    assert.equal(gc.remainingSessions, 4); // 1 active + 3 retained closed
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pass 5 baseline ratchet gate: CLI --baseline detects regression and exits 2", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-ratchet-"));
  try {
    const file = path.join(tmp, "ui.html");
    const baseFile = path.join(tmp, "baseline.json");

    const run = async (args) => {
      const out = makeCaptureStream();
      const err = makeCaptureStream();
      const code = await runCli(args, { cwd: tmp, stdout: out.stream, stderr: err.stream, env: {} });
      return { code, stdout: out.text(), stderr: err.text() };
    };

    // Baseline clean -> 100/100
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><main><h1>Clean</h1></main></body></html>`);
    const b = await run(["check", "ui.html", "--json"]);
    assert.equal(b.code, 0);
    fs.writeFileSync(baseFile, b.stdout);

    // Introduce even a single advisory (normally exit 0 without --strict!) -> --baseline MUST exit 2!
    fs.writeFileSync(
      file,
      `<!DOCTYPE html><html lang="en"><head><style>.x{box-shadow:4px 4px 0 #000;}</style></head><body><main><h1>Clean</h1></main></body></html>`
    );
    const noBase = await run(["check", "ui.html"]);
    assert.equal(noBase.code, 0, "Advisory alone exits 0 without --strict or --baseline");

    const withBase = await run(["check", "ui.html", "--baseline", "baseline.json"]);
    assert.equal(withBase.code, 2, "Baseline ratchet must exit 2 on any score/pillar regression");
    assert.ok(withBase.stderr.includes("Baseline regression detected"));

    // Verify compareScores API directly
    const cmp = compareScores({ score: 95, pillars: { a11y: 100, quality: 95, slop: 95, motion: 100, tokens: 100 } }, { score: 96, pillars: { a11y: 90, quality: 100, slop: 100, motion: 100, tokens: 100 } });
    assert.equal(cmp.regressed, true, "Even if composite rises, an a11y pillar drop MUST flag regression");
    assert.equal(cmp.regressedPillars[0].pillar, "a11y");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
