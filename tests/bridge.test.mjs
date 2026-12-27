import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import {
  sessionStart,
  sessionClose,
  claimTarget,
  reconcileTargets,
  getContextBrief,
  settleTargets,
  finalizeTargets,
  verifyLedger,
  normalizeTarget,
  withLock,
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

test("anti-duplication: exclusive leases block duplicate & triple work across concurrent sessions", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-bridge-"));
  try {
    const file = path.join(tmp, "app.html");
    fs.writeFileSync(file, `<html lang="en"><body><h1>Hi</h1></body></html>`);

    const a = sessionStart(tmp, { agent: "claude", role: "polish" });
    const b = sessionStart(tmp, { agent: "codex", role: "audit" });
    const c = sessionStart(tmp, { agent: "cursor", role: "harden" });

    // Session A claims app.html
    const claimA = claimTarget(tmp, { sessionId: a.sessionId, target: "app.html", purpose: "polish" });
    assert.equal(claimA.ok, true);
    assert.equal(claimA.code, "CLAIMED");

    // Session B & C blocked from duplicating/tripling work
    const claimB = claimTarget(tmp, { sessionId: b.sessionId, target: "app.html", purpose: "audit" });
    assert.equal(claimB.ok, false);
    assert.equal(claimB.code, "CLAIM_CONFLICT");
    assert.equal(claimB.owner.sessionId, a.sessionId);

    const claimC = claimTarget(tmp, { sessionId: c.sessionId, target: "app.html", purpose: "harden" });
    assert.equal(claimC.ok, false);
    assert.equal(claimC.code, "CLAIM_CONFLICT");

    // Context brief for B explicitly warns doNotTouchClaims
    const briefB = getContextBrief(tmp, { sessionId: b.sessionId });
    assert.equal(briefB.doNotTouchClaims.length, 1);
    assert.equal(briefB.doNotTouchClaims[0].target, "app.html");

    // Closing A releases its leases so B can cleanly claim
    const closed = sessionClose(tmp, { sessionId: a.sessionId });
    assert.deepEqual(closed.released, ["app.html"]);

    const claimB2 = claimTarget(tmp, { sessionId: b.sessionId, target: "app.html" });
    assert.equal(claimB2.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("knowledge reconciliation: SHA-256 caching skips unchanged files and computes exact deltas", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-reconcile-"));
  try {
    const file = path.join(tmp, "page.html");
    fs.writeFileSync(file, `<html><body><button tabindex="4">Go</button></body></html>`);

    const s = sessionStart(tmp, { agent: "worker" });

    // First reconcile scans
    const r1 = reconcileTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(r1.scannedCount, 1);
    assert.equal(r1.cacheHits, 0);
    assert.ok(r1.results[0].delta.added.length >= 2);

    // Second reconcile on unchanged file -> pure cache hit (0 scans)
    const r2 = reconcileTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(r2.scannedCount, 0);
    assert.equal(r2.cacheHits, 1);
    assert.equal(r2.results[0].action, "cached");

    // Fix lang, keep positive tabindex, add broken img -> exact added/resolved/persisting delta
    fs.writeFileSync(file, `<html lang="en"><body><button tabindex="4">Go</button><img src="" /></body></html>`);
    const r3 = reconcileTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(r3.scannedCount, 1);
    assert.ok(r3.results[0].delta.resolved.some((f) => f.ruleId === "missing-lang-attr"));
    assert.ok(r3.results[0].delta.persisting.some((f) => f.ruleId === "positive-tabindex"));
    assert.ok(r3.results[0].delta.added.some((f) => f.ruleId === "broken-image"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("anti-context-leak: delta-only briefs advance lastAckEpoch and obey maxBytes cap", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-leak-"));
  try {
    for (let i = 0; i < 6; i++) {
      fs.writeFileSync(
        path.join(tmp, `view-${i}.html`),
        `<html><body><div onClick="x()" tabindex="5">Supercharge ${i}</div><img src="" /></body></html>`
      );
    }
    const files = Array.from({ length: 6 }, (_, i) => path.join(tmp, `view-${i}.html`));
    const s = sessionStart(tmp, { agent: "claude" });
    reconcileTargets(tmp, files, { sessionId: s.sessionId });

    // Strictly bounded brief (respects maxBytes cap and paginates remaining deltas without dropping them)
    const b1 = getContextBrief(tmp, { sessionId: s.sessionId, maxBytes: 1200 });
    assert.ok(Buffer.byteLength(JSON.stringify(b1), "utf8") <= 1200);
    assert.equal(b1.truncated, true);
    assert.ok(b1.remainingDeltas > 0);

    // Drain remaining pages cleanly with full budget
    const b2 = getContextBrief(tmp, { sessionId: s.sessionId, maxBytes: 8192 });
    assert.equal(b2.remainingDeltas, 0);

    // Once caught up, subsequent call emits 0 deltas (zero context leak!)
    const b3 = getContextBrief(tmp, { sessionId: s.sessionId, maxBytes: 4096 });
    assert.equal(b3.deltas.length, 0);
    assert.equal(b3.fromEpoch, b3.toEpoch);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("settlement, TOCTOU finality protection, drift reopen, and tamper-evident ledger", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-finality-"));
  try {
    const file = path.join(tmp, "clean.html");
    fs.writeFileSync(file, `<html><body><img src="" /></body></html>`);
    const s = sessionStart(tmp, { agent: "finisher" });

    // 1. Settlement rejected while blocking defects exist
    const badSettle = settleTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(badSettle.ok, false);
    assert.equal(badSettle.rejected[0].code, "SETTLEMENT_REJECTED");

    // 2. Clean file -> settle succeeds
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><main><h1>Done</h1></main></body></html>`);
    const okSettle = settleTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(okSettle.ok, true);

    // 3. Simulate TOCTOU mutation between settle and finalize -> finality MUST reject!
    fs.writeFileSync(file, `<!DOCTYPE html><html lang="en"><body><main><h1>Sneaky edit</h1></main></body></html>`);
    const toctouFin = finalizeTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(toctouFin.ok, false);
    assert.equal(toctouFin.code, "FINALITY_REJECTED");
    assert.ok(toctouFin.errors[0].includes("TOCTOU drift"));

    // 4. Re-settle and finalize cleanly
    assert.equal(settleTargets(tmp, [file], { sessionId: s.sessionId }).ok, true);
    const fin = finalizeTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(fin.ok, true);
    assert.equal(fin.prevReceiptHash, "GENESIS");
    assert.equal(fin.receiptHash.length, 64);

    // 5. Claiming unchanged finalized file is blocked (ALREADY_FINALIZED)
    const redundantClaim = claimTarget(tmp, { sessionId: s.sessionId, target: "clean.html" });
    assert.equal(redundantClaim.ok, false);
    assert.equal(redundantClaim.code, "ALREADY_FINALIZED");

    // 6. Ledger verifies cleanly from GENESIS
    const v1 = verifyLedger(tmp);
    assert.equal(v1.ok, true);
    assert.equal(v1.entries, 1);

    // 7. Mutating finalized file on disk triggers automatic drift-reopened on reconcile
    fs.writeFileSync(file, `<html><body>Drifted</body></html>`);
    const drift = reconcileTargets(tmp, [file], { sessionId: s.sessionId });
    assert.equal(drift.driftReopened, 1);
    assert.equal(drift.results[0].action, "drift-reopened");

    // 8. Tampering with .heav3ns/ledger.jsonl is caught cryptographically
    const ledgerPath = path.join(tmp, ".heav3ns", "ledger.jsonl");
    const tampered = fs.readFileSync(ledgerPath, "utf8").replace("finisher", "attacker");
    fs.writeFileSync(ledgerPath, tampered, "utf8");
    const v2 = verifyLedger(tmp);
    assert.equal(v2.ok, false);
    assert.ok(v2.errors.some((e) => e.includes("tampered")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("hardening: path traversal rejection, stale dead-PID lock reclamation, and CLI bridge E2E", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heav3ns-hard-"));
  try {
    // 1. Path traversal rejected
    assert.throws(() => normalizeTarget(tmp, "../../etc/passwd"), /escapes workspace root/);

    // 2. Dead-PID stale lock automatically reclaimed without hanging
    const lockPath = path.join(tmp, ".heav3ns", "test.lock");
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, acquiredAt: Date.now() - 1000 }));
    const val = withLock(lockPath, () => 42, { timeoutMs: 1000 });
    assert.equal(val, 42);

    // 3. CLI end-to-end flow: session start -> claim -> reconcile -> context -> settle -> finalize -> ledger verify -> doctor
    const run = async (args) => {
      const out = makeCaptureStream();
      const err = makeCaptureStream();
      const code = await runCli(args, { cwd: tmp, stdout: out.stream, stderr: err.stream, env: {} });
      return { code, stdout: out.text(), stderr: err.text() };
    };

    fs.writeFileSync(path.join(tmp, "ui.html"), `<!DOCTYPE html><html lang="en"><body><main><h1>OK</h1></main></body></html>`);

    const sStart = await run(["session", "start", "--agent", "cli-test", "--json"]);
    assert.equal(sStart.code, 0);
    const sid = JSON.parse(sStart.stdout).sessionId;

    assert.equal((await run(["claim", "ui.html", "--session", sid])).code, 0);
    assert.equal((await run(["reconcile", "ui.html", "--session", sid])).code, 0);
    assert.equal((await run(["context", "--session", sid])).code, 0);
    assert.equal((await run(["settle", "ui.html", "--session", sid])).code, 0);
    assert.equal((await run(["finalize", "ui.html", "--session", sid])).code, 0);
    assert.equal((await run(["ledger", "verify"])).code, 0);
    assert.equal((await run(["doctor"])).code, 0);
    assert.equal((await run(["session", "close", "--session", sid])).code, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
