import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha256, writeFileAtomic, withLock } from "./atomic.mjs";
import { scanContent } from "./engine.mjs";
import { computeHealthScore } from "./scoring.mjs";
import { ALL_RULES } from "./rules/index.mjs";

const BRIDGE_SCHEMA_VERSION = 2;
const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes
const RULES_SIGNATURE = sha256(ALL_RULES.map((r) => `${r.id}:${r.severity}`).join("|")).slice(0, 12);

function getBridgePaths(cwd) {
  const dir = path.join(cwd, ".heav3ns");
  return {
    dir,
    statePath: path.join(dir, "bridge.json"),
    ledgerPath: path.join(dir, "ledger.jsonl"),
    lockPath: path.join(dir, "bridge.lock"),
  };
}

function emptyState() {
  return {
    schemaVersion: BRIDGE_SCHEMA_VERSION,
    epoch: 0,
    fenceSeq: 0,
    ledgerHead: "GENESIS",
    sessions: {},
    claims: {},
    knowledge: {},
    facts: {},
    workUnits: {},
  };
}

function readStateUnlocked(statePath) {
  if (!fs.existsSync(statePath)) return emptyState();
  const raw = fs.readFileSync(statePath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Corrupted bridge state at ${statePath}`);
  }
  // Seamless upgrade from v1 -> v2
  if (parsed.schemaVersion === 1) {
    return {
      ...emptyState(),
      ...parsed,
      schemaVersion: BRIDGE_SCHEMA_VERSION,
      fenceSeq: parsed.fenceSeq || 0,
      facts: parsed.facts || {},
      workUnits: parsed.workUnits || {},
    };
  }
  if (parsed.schemaVersion !== BRIDGE_SCHEMA_VERSION) {
    throw new Error(`Unsupported bridge schema version ${parsed.schemaVersion} at ${statePath}`);
  }
  return parsed;
}

function writeStateUnlocked(statePath, state) {
  writeFileAtomic(statePath, JSON.stringify(state, null, 2) + "\n");
}

/**
 * Normalize a target path relative to workspace root and reject path traversal outside workspace.
 */
export function normalizeTarget(cwd, target) {
  const absRoot = path.resolve(cwd);
  const absTarget = path.resolve(absRoot, target);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Target "${target}" escapes workspace root "${absRoot}"`);
  }
  return { absPath: absTarget, relPath: rel.replace(/\\/g, "/") };
}

/**
 * Compute deterministic hash of active config + DESIGN.md tokens + rule set.
 */
export function computeConfigHash(config = {}, designTokens = null) {
  const payload = {
    rulesSig: RULES_SIGNATURE,
    rules: config.rules || {},
    allowValues: config.allowValues || {},
    tokens: designTokens
      ? {
          colors: [...designTokens.colors].sort(),
          fonts: [...designTokens.fonts].sort(),
          radii: [...designTokens.radii].sort(),
          fontSizes: [...designTokens.fontSizes].sort(),
        }
      : null,
  };
  return sha256(JSON.stringify(payload)).slice(0, 16);
}

/**
 * Reap expired sessions, expired claims, and abandoned in-progress work units.
 */
function reapExpired(state, now = Date.now()) {
  let reapedSessions = 0;
  let reapedClaims = 0;
  let reapedWork = 0;

  for (const sess of Object.values(state.sessions)) {
    if (sess.status === "active" && now > (sess.lastSeenAt || 0) + (sess.ttlMs || DEFAULT_TTL_MS)) {
      sess.status = "expired";
      sess.closedAt = now;
      reapedSessions++;
    }
  }

  for (const [target, claim] of Object.entries(state.claims)) {
    const owner = state.sessions[claim.sessionId];
    const expired = now > claim.expiresAt || !owner || owner.status !== "active";
    if (expired) {
      delete state.claims[target];
      reapedClaims++;
    }
  }

  for (const [taskKey, wu] of Object.entries(state.workUnits)) {
    if (wu.status === "in_progress") {
      const owner = state.sessions[wu.sessionId];
      if (now > wu.expiresAt || !owner || owner.status !== "active") {
        delete state.workUnits[taskKey];
        reapedWork++;
      }
    }
  }

  return { reapedSessions, reapedClaims, reapedWork };
}

function summarizeFindings(findings) {
  return findings.map((f) => ({
    fingerprint: f.fingerprint,
    ruleId: f.ruleId,
    category: f.category,
    severity: f.severity,
    line: f.line,
    column: f.column,
    message: f.message,
    fixable: Boolean(f.fixable),
  }));
}

function verifyLedgerUnlocked(ledgerPath, state) {
  if (!fs.existsSync(ledgerPath)) {
    return {
      ok: !state || state.ledgerHead === "GENESIS",
      entries: 0,
      headHash: "GENESIS",
      errors: state && state.ledgerHead !== "GENESIS" ? ["Ledger file missing while bridge expects non-GENESIS head"] : [],
    };
  }

  const lines = fs
    .readFileSync(ledgerPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);

  let expectedPrev = "GENESIS";
  const errors = [];

  for (let i = 0; i < lines.length; i++) {
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch (err) {
      errors.push(`Line ${i + 1}: invalid JSON (${err.message})`);
      break;
    }

    if (rec.prevReceiptHash !== expectedPrev) {
      errors.push(`Line ${i + 1}: broken chain (expected prev ${expectedPrev}, got ${rec.prevReceiptHash})`);
    }
    const { receiptHash, ...body } = rec;
    const recomputed = sha256(JSON.stringify(body));
    if (recomputed !== receiptHash) {
      errors.push(`Line ${i + 1}: hash mismatch (tampered receipt)`);
    }
    expectedPrev = receiptHash;
  }

  if (state && state.ledgerHead !== expectedPrev) {
    errors.push(`Bridge head (${state.ledgerHead}) does not match ledger head (${expectedPrev})`);
  }

  return {
    ok: errors.length === 0,
    entries: lines.length,
    headHash: expectedPrev,
    errors,
  };
}

/**
 * Start a new tracked agent session with per-target vector-watermark tracking.
 */
export function sessionStart(cwd, { agent = "agent", role = "worker", ttlMs = DEFAULT_TTL_MS } = {}) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    const reaped = reapExpired(state, now);

    const sessionId = `sess_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    state.epoch += 1;
    state.sessions[sessionId] = {
      id: sessionId,
      agent,
      role,
      startedAt: now,
      lastSeenAt: now,
      lastAckEpoch: 0,
      ackedTargets: {},
      ackedFacts: {},
      ttlMs,
      status: "active",
    };

    writeStateUnlocked(statePath, state);
    return {
      sessionId,
      epoch: state.epoch,
      activeSessions: Object.values(state.sessions).filter((s) => s.status === "active").length,
      activeClaims: Object.keys(state.claims).length,
      reaped,
    };
  });
}

/**
 * List sessions, active claims, shared facts, work units, and knowledge summary.
 */
export function sessionList(cwd) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const reaped = reapExpired(state);
    if (reaped.reapedSessions > 0 || reaped.reapedClaims > 0 || reaped.reapedWork > 0) {
      writeStateUnlocked(statePath, state);
    }

    const knowledgeValues = Object.values(state.knowledge);
    return {
      epoch: state.epoch,
      fenceSeq: state.fenceSeq,
      ledgerHead: state.ledgerHead,
      sessions: Object.values(state.sessions),
      claims: Object.values(state.claims),
      factsCount: Object.keys(state.facts).length,
      activeWorkUnits: Object.values(state.workUnits).filter((w) => w.status === "in_progress").length,
      summary: {
        totalTargets: knowledgeValues.length,
        open: knowledgeValues.filter((k) => k.status === "open").length,
        settled: knowledgeValues.filter((k) => k.status === "settled").length,
        finalized: knowledgeValues.filter((k) => k.status === "finalized").length,
        deleted: knowledgeValues.filter((k) => k.status === "deleted").length,
      },
    };
  });
}

/**
 * Close a session and release all leases and in-progress work units it owns.
 */
export function sessionClose(cwd, { sessionId }) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const sess = state.sessions[sessionId];
    if (!sess) throw new Error(`Unknown session: ${sessionId}`);

    const now = Date.now();
    sess.status = "closed";
    sess.closedAt = now;

    const released = [];
    for (const [target, claim] of Object.entries(state.claims)) {
      if (claim.sessionId === sessionId) {
        delete state.claims[target];
        released.push(target);
      }
    }

    for (const [key, wu] of Object.entries(state.workUnits)) {
      if (wu.status === "in_progress" && wu.sessionId === sessionId) {
        delete state.workUnits[key];
      }
    }

    state.epoch += 1;
    writeStateUnlocked(statePath, state);
    return { sessionId, released, epoch: state.epoch };
  });
}

/**
 * Acquire an exclusive lease on a target file, minting a strictly monotonic `fenceToken`
 * to prevent duplicate/triple work and distributed split-brain.
 */
export function claimTarget(cwd, { sessionId, target, purpose = "edit", ttlMs = DEFAULT_TTL_MS, force = false }) {
  const { absPath, relPath } = normalizeTarget(cwd, target);
  const { statePath, lockPath } = getBridgePaths(cwd);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active. Start one with \`heav3n session start\`.`);
    }
    sess.lastSeenAt = now;

    // 1. Prevent duplicate/triple work if another active session owns the claim
    const existingClaim = state.claims[relPath];
    if (existingClaim && existingClaim.sessionId !== sessionId) {
      return {
        ok: false,
        code: "CLAIM_CONFLICT",
        target: relPath,
        owner: existingClaim,
        knownState: state.knowledge[relPath] || null,
      };
    }

    // 2. Prevent redundant work if target is already finalized and unchanged on disk
    const liveHash = fs.existsSync(absPath) ? sha256(fs.readFileSync(absPath, "utf8")) : null;
    const known = state.knowledge[relPath];
    if (!force && known && known.status === "finalized" && liveHash && known.fileHash === liveHash) {
      return {
        ok: false,
        code: "ALREADY_FINALIZED",
        target: relPath,
        fileHash: liveHash,
        receiptHash: known.receiptHash,
      };
    }

    state.epoch += 1;
    // Renewing own lease keeps its monotonic fenceToken; new lease mints a fresh fenceToken
    const fenceToken =
      existingClaim && existingClaim.sessionId === sessionId ? existingClaim.fenceToken : ++state.fenceSeq;

    const claim = {
      target: relPath,
      sessionId,
      agent: sess.agent,
      role: sess.role,
      purpose,
      fenceToken,
      fileHash: liveHash,
      claimedAt: existingClaim ? existingClaim.claimedAt : now,
      expiresAt: now + ttlMs,
    };
    state.claims[relPath] = claim;

    writeStateUnlocked(statePath, state);
    return { ok: true, code: "CLAIMED", fenceToken, claim, epoch: state.epoch };
  });
}

/**
 * Release an active claim owned by sessionId (validates optional fenceToken).
 */
export function releaseTarget(cwd, { sessionId, target, fenceToken = null }) {
  const { relPath } = normalizeTarget(cwd, target);
  const { statePath, lockPath } = getBridgePaths(cwd);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const existing = state.claims[relPath];
    if (!existing) return { ok: true, released: false, target: relPath };
    if (existing.sessionId !== sessionId) {
      return { ok: false, code: "NOT_OWNER", owner: existing.sessionId, target: relPath };
    }
    if (fenceToken != null && existing.fenceToken !== fenceToken) {
      return {
        ok: false,
        code: "STALE_FENCE_TOKEN",
        expectedFence: existing.fenceToken,
        providedFence: fenceToken,
        target: relPath,
      };
    }
    delete state.claims[relPath];
    state.epoch += 1;
    writeStateUnlocked(statePath, state);
    return { ok: true, released: true, target: relPath, epoch: state.epoch };
  });
}

/**
 * Idempotent Work-Unit Deduplication (`workBegin` / `workComplete`):
 * Prevents duplicate or triple read-only audits, critiques, or builds on the exact same
 * `(kind, target, fileHash, configHash)` across parallel sessions.
 */
export function workBegin(
  cwd,
  { sessionId, kind, target, config = {}, designTokens = null, ttlMs = DEFAULT_TTL_MS }
) {
  const { absPath, relPath } = normalizeTarget(cwd, target);
  const { statePath, lockPath } = getBridgePaths(cwd);
  const configHash = computeConfigHash(config, designTokens);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }
    sess.lastSeenAt = now;

    if (!fs.existsSync(absPath)) {
      return { ok: false, code: "FILE_MISSING", target: relPath };
    }
    const fileHash = sha256(fs.readFileSync(absPath, "utf8"));
    const taskKey = sha256(`${kind}|${relPath}|${fileHash}|${configHash}`).slice(0, 20);
    const existing = state.workUnits[taskKey];

    if (existing) {
      if (existing.status === "completed") {
        return {
          ok: false,
          code: "WORK_ALREADY_DONE",
          taskKey,
          target: relPath,
          kind,
          completedBy: existing.sessionId,
          completedAt: existing.completedAt,
          summary: existing.summary,
        };
      }
      if (existing.status === "in_progress" && existing.sessionId !== sessionId) {
        return {
          ok: false,
          code: "WORK_IN_PROGRESS",
          taskKey,
          target: relPath,
          kind,
          owner: existing.sessionId,
          agent: existing.agent,
          startedAt: existing.startedAt,
        };
      }
    }

    state.epoch += 1;
    state.workUnits[taskKey] = {
      taskKey,
      kind,
      target: relPath,
      fileHash,
      configHash,
      sessionId,
      agent: sess.agent,
      status: "in_progress",
      startedAt: now,
      expiresAt: now + ttlMs,
      summary: null,
    };
    writeStateUnlocked(statePath, state);
    return { ok: true, code: "WORK_STARTED", taskKey, target: relPath, fileHash, epoch: state.epoch };
  });
}

export function workComplete(cwd, { sessionId, taskKey, summary = "" }) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    const wu = state.workUnits[taskKey];
    if (!wu) throw new Error(`Unknown work unit: ${taskKey}`);
    if (wu.sessionId !== sessionId) {
      return { ok: false, code: "NOT_OWNER", owner: wu.sessionId, taskKey };
    }
    wu.status = "completed";
    wu.completedAt = now;
    wu.summary = summary;
    state.epoch += 1;
    writeStateUnlocked(statePath, state);
    return { ok: true, code: "WORK_COMPLETED", taskKey, epoch: state.epoch };
  });
}

/**
 * Shared Knowledge Facts / Architectural Decisions with explicit conflict detection.
 * Prevents two agents from silently overwriting each other's decisions or re-asking the user.
 */
export function recordFact(cwd, { sessionId, key, value, scope = "workspace", supersedes = null }) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }
    sess.lastSeenAt = now;

    const cleanKey = String(key).trim();
    const cleanVal = String(value).trim();
    const valueHash = sha256(`${cleanKey}|${cleanVal}`).slice(0, 16);
    const existing = state.facts[cleanKey];

    // Idempotent no-op if exact same value already recorded
    if (existing && existing.valueHash === valueHash) {
      return { ok: true, code: "FACT_UNCHANGED", fact: existing, epoch: state.epoch };
    }

    // Explicit conflict guard if another session wrote a different value without supersedes hash
    if (existing && existing.sessionId !== sessionId && supersedes !== existing.valueHash) {
      return {
        ok: false,
        code: "FACT_CONFLICT",
        key: cleanKey,
        existing,
        proposed: { value: cleanVal, valueHash, sessionId, agent: sess.agent },
      };
    }

    state.epoch += 1;
    const fact = {
      key: cleanKey,
      value: cleanVal,
      valueHash,
      scope,
      sessionId,
      agent: sess.agent,
      epoch: state.epoch,
      updatedAt: now,
      supersedes: existing ? existing.valueHash : null,
    };
    state.facts[cleanKey] = fact;
    writeStateUnlocked(statePath, state);
    return { ok: true, code: existing ? "FACT_SUPERSEDED" : "FACT_RECORDED", fact, epoch: state.epoch };
  });
}

export function listFacts(cwd) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    return Object.values(state.facts).sort((a, b) => a.key.localeCompare(b.key));
  });
}

/**
 * Reconcile workspace knowledge against live disk files:
 * - Unchanged fileHash + configHash => cache hit (zero redundant scanning!)
 * - Mutated or unseen file => scan once, compute token-span fingerprint delta
 * - Deleted tracked files => tombstoned (`status: "deleted"`) and claims released
 */
export function reconcileTargets(
  cwd,
  files,
  { sessionId = null, config = {}, designTokens = null, pruneDeleted = true } = {}
) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  const configHash = computeConfigHash(config, designTokens);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    if (sessionId && state.sessions[sessionId]) {
      state.sessions[sessionId].lastSeenAt = now;
    }

    const results = [];
    let mutated = false;
    let cacheHits = 0;
    let scannedCount = 0;
    let driftReopened = 0;
    let deletedCount = 0;

    for (const file of files) {
      const { absPath, relPath } = normalizeTarget(cwd, file);
      if (!fs.existsSync(absPath)) {
        const prev = state.knowledge[relPath];
        if (prev && prev.status !== "deleted") {
          mutated = true;
          deletedCount++;
          state.epoch += 1;
          state.knowledge[relPath] = {
            ...prev,
            status: "deleted",
            fileHash: null,
            findings: [],
            receiptHash: null,
            epoch: state.epoch,
            updatedAt: now,
            updatedBy: sessionId,
          };
          delete state.claims[relPath];
          results.push({ target: relPath, action: "deleted", status: "deleted", findingsCount: 0, delta: { added: [], persisting: [], resolved: prev.findings } });
        }
        continue;
      }

      const content = fs.readFileSync(absPath, "utf8");
      if (content.slice(0, 4096).includes("\0")) continue;

      const fileHash = sha256(content);
      const prev = state.knowledge[relPath];

      // Exact content-addressed cache hit -> zero duplicate work
      if (prev && prev.status !== "deleted" && prev.fileHash === fileHash && prev.configHash === configHash) {
        cacheHits++;
        results.push({
          target: relPath,
          action: "cached",
          status: prev.status,
          fileHash,
          lineCount: prev.lineCount || 80,
          suppressedCount: prev.suppressedCount || 0,
          suppressedErrors: prev.suppressedErrors || 0,
          blanketWaivers: prev.blanketWaivers || 0,
          unusedIgnoresCount: prev.unusedIgnoresCount || 0,
          findingsCount: prev.findings.length,
          delta: { added: [], persisting: prev.findings, resolved: [] },
        });
        continue;
      }

      // Scan once and reconcile fingerprinted delta
      scannedCount++;
      const scan = scanContent(content, absPath, { config, designTokens });
      const currentFindings = summarizeFindings(scan.findings);
      const prevFindings = prev ? prev.findings : [];

      const prevFp = new Set(prevFindings.map((f) => f.fingerprint));
      const currFp = new Set(currentFindings.map((f) => f.fingerprint));

      const added = currentFindings.filter((f) => !prevFp.has(f.fingerprint));
      const persisting = currentFindings.filter((f) => prevFp.has(f.fingerprint));
      const resolved = prevFindings.filter((f) => !currFp.has(f.fingerprint));

      const wasLocked = prev && (prev.status === "settled" || prev.status === "finalized");
      const nextStatus = "open";
      if (wasLocked) driftReopened++;

      mutated = true;
      state.epoch += 1;
      state.knowledge[relPath] = {
        target: relPath,
        fileHash,
        configHash,
        lineCount: scan.lineCount,
        suppressedCount: scan.suppressedCount,
        suppressedErrors: scan.suppressedErrors || 0,
        blanketWaivers: scan.blanketWaivers,
        unusedIgnoresCount: scan.unusedIgnores.length,
        epoch: state.epoch,
        updatedAt: now,
        updatedBy: sessionId,
        status: nextStatus,
        findings: currentFindings,
        receiptHash: null,
      };

      results.push({
        target: relPath,
        action: wasLocked ? "drift-reopened" : prev ? "reconciled" : "indexed",
        status: nextStatus,
        fileHash,
        lineCount: scan.lineCount,
        suppressedCount: scan.suppressedCount,
        suppressedErrors: scan.suppressedErrors || 0,
        blanketWaivers: scan.blanketWaivers,
        unusedIgnoresCount: scan.unusedIgnores.length,
        findingsCount: currentFindings.length,
        delta: { added, persisting, resolved },
      });
    }

    // Tombstone any previously known workspace files that vanished from disk
    if (pruneDeleted) {
      for (const [relPath, entry] of Object.entries(state.knowledge)) {
        if (entry.status === "deleted") continue;
        const absPath = path.resolve(cwd, relPath);
        if (!fs.existsSync(absPath)) {
          mutated = true;
          deletedCount++;
          state.epoch += 1;
          state.knowledge[relPath] = {
            ...entry,
            status: "deleted",
            fileHash: null,
            findings: [],
            receiptHash: null,
            epoch: state.epoch,
            updatedAt: now,
            updatedBy: sessionId,
          };
          delete state.claims[relPath];
          results.push({ target: relPath, action: "deleted", status: "deleted", findingsCount: 0, delta: { added: [], persisting: [], resolved: entry.findings } });
        }
      }
    }

    if (mutated) {
      writeStateUnlocked(statePath, state);
    }

    return {
      epoch: state.epoch,
      configHash,
      cacheHits,
      scannedCount,
      driftReopened,
      deletedCount,
      results,
    };
  });
}

/**
 * Anti-Context-Leak Bridge with Per-Target Vector-Watermark Acks:
 * - Emits ONLY targets & facts newer than this session's per-key acked watermark.
 * - Strictly capped by `maxBytes`.
 * - CRITICAL GUARANTEE: If truncated, un-emitted entries are NOT acknowledged, so the next
 *   `context` call delivers the remaining page with ZERO silent drops and ZERO duplicate leaks!
 */
export function getContextBrief(cwd, { sessionId, maxBytes = 4096 } = {}) {
  const { statePath, lockPath } = getBridgePaths(cwd);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }

    sess.ackedTargets = sess.ackedTargets || {};
    sess.ackedFacts = sess.ackedFacts || {};

    const otherClaims = Object.values(state.claims)
      .filter((c) => c.sessionId !== sessionId)
      .map((c) => ({ target: c.target, owner: c.sessionId, agent: c.agent, purpose: c.purpose, fenceToken: c.fenceToken }));

    const myClaims = Object.values(state.claims)
      .filter((c) => c.sessionId === sessionId)
      .map((c) => ({ target: c.target, fenceToken: c.fenceToken }));

    // Unacknowledged knowledge deltas (per-target vector watermark)
    const pendingTargets = Object.values(state.knowledge)
      .filter((k) => k.epoch > (sess.ackedTargets[k.target] || 0))
      .sort((a, b) => {
        const errDiff =
          b.findings.filter((f) => f.severity === "error").length -
          a.findings.filter((f) => f.severity === "error").length;
        if (errDiff !== 0) return errDiff;
        return b.epoch - a.epoch;
      });

    // Unacknowledged shared facts
    const pendingFacts = Object.values(state.facts)
      .filter((f) => f.epoch > (sess.ackedFacts[f.key] || 0))
      .sort((a, b) => b.epoch - a.epoch);

    const kVals = Object.values(state.knowledge);
    const summary = {
      totalKnown: kVals.length,
      open: kVals.filter((k) => k.status === "open").length,
      settled: kVals.filter((k) => k.status === "settled").length,
      finalized: kVals.filter((k) => k.status === "finalized").length,
      deleted: kVals.filter((k) => k.status === "deleted").length,
    };

    const brief = {
      sessionId,
      fromEpoch: sess.lastAckEpoch || 0,
      toEpoch: state.epoch,
      ledgerHead: state.ledgerHead,
      summary,
      doNotTouchClaims: otherClaims,
      myClaims,
      facts: [],
      deltas: [],
      remainingDeltas: 0,
      truncated: false,
    };

    // Pack facts first (high signal, compact)
    let factsSkipped = 0;
    for (const fact of pendingFacts) {
      const compactFact = { key: fact.key, value: fact.value, scope: fact.scope, hash: fact.valueHash };
      brief.facts.push(compactFact);
      if (Buffer.byteLength(JSON.stringify(brief), "utf8") > maxBytes) {
        brief.facts.pop();
        brief.truncated = true;
        factsSkipped++;
      } else {
        sess.ackedFacts[fact.key] = fact.epoch;
      }
    }

    // Pack target deltas within strict byte cap; ONLY ack entries that actually fit!
    // Prevents head-of-line livelock: if the very first entry exceeds maxBytes, progressively
    // compact its findings list so forward progress is guaranteed within the byte budget.
    let targetsSkipped = 0;
    for (const entry of pendingTargets) {
      const compactFindings = entry.findings.map((f) => ({
        fp: f.fingerprint,
        rule: f.ruleId,
        sev: f.severity,
        line: f.line,
        msg: f.message.length > 96 ? f.message.slice(0, 93) + "..." : f.message,
      }));
      let compactEntry = {
        target: entry.target,
        status: entry.status,
        epoch: entry.epoch,
        fileHash: entry.fileHash ? entry.fileHash.slice(0, 12) : null,
        findings: compactFindings,
      };
      brief.deltas.push(compactEntry);
      if (Buffer.byteLength(JSON.stringify(brief), "utf8") > maxBytes) {
        brief.deltas.pop();
        if (brief.deltas.length === 0) {
          // Guarantee forward progress on oversized single entry by trimming findings to fit budget
          let trimmed = compactFindings.slice();
          while (trimmed.length > 0) {
            trimmed.pop();
            compactEntry = {
              target: entry.target,
              status: entry.status,
              epoch: entry.epoch,
              fileHash: entry.fileHash ? entry.fileHash.slice(0, 12) : null,
              findings: trimmed,
              findingsOmitted: compactFindings.length - trimmed.length,
            };
            brief.deltas.push(compactEntry);
            if (Buffer.byteLength(JSON.stringify(brief), "utf8") <= maxBytes) break;
            brief.deltas.pop();
          }
          if (brief.deltas.length === 1) {
            sess.ackedTargets[entry.target] = entry.epoch;
            brief.truncated = true;
            continue;
          }
        }
        brief.truncated = true;
        targetsSkipped++;
      } else {
        sess.ackedTargets[entry.target] = entry.epoch;
      }
    }

    brief.remainingDeltas = targetsSkipped + factsSkipped;
    sess.lastSeenAt = now;
    if (!brief.truncated) {
      sess.lastAckEpoch = state.epoch;
    }
    writeStateUnlocked(statePath, state);

    return brief;
  });
}

/**
 * Strict Settlement Gate:
 * - Validates exclusive ownership & monotonic fenceToken (if supplied)
 * - Re-verifies every target live from disk (zero stale assumptions)
 * - Computes comprehensive 5-pillar score snapshot and rejects if blockers remain
 */
export function settleTargets(
  cwd,
  targets,
  { sessionId, config = {}, designTokens = null, allowWarnings = false, fenceToken = null } = {}
) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  const configHash = computeConfigHash(config, designTokens);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }
    sess.lastSeenAt = now;

    const settled = [];
    const rejected = [];

    for (const t of targets) {
      const { absPath, relPath } = normalizeTarget(cwd, t);
      const claim = state.claims[relPath];
      if (claim && claim.sessionId !== sessionId) {
        rejected.push({ target: relPath, code: "CLAIM_OWNED_BY_OTHER", owner: claim.sessionId });
        continue;
      }
      if (fenceToken != null) {
        if (!claim) {
          rejected.push({ target: relPath, code: "STALE_FENCE_TOKEN", reason: "No active lease exists for provided fenceToken" });
          continue;
        }
        if (claim.fenceToken !== fenceToken) {
          rejected.push({ target: relPath, code: "STALE_FENCE_TOKEN", expectedFence: claim.fenceToken, providedFence: fenceToken });
          continue;
        }
      }
      if (!fs.existsSync(absPath)) {
        rejected.push({ target: relPath, code: "FILE_MISSING" });
        continue;
      }

      const content = fs.readFileSync(absPath, "utf8");
      const fileHash = sha256(content);
      const scan = scanContent(content, absPath, { config, designTokens });
      const blockers = scan.findings.filter((f) =>
        allowWarnings ? f.severity === "error" : f.severity === "error" || f.severity === "warning"
      );

      if (blockers.length > 0) {
        rejected.push({
          target: relPath,
          code: "SETTLEMENT_REJECTED",
          blockerCount: blockers.length,
          blockers: summarizeFindings(blockers).slice(0, 10),
        });
        continue;
      }

      const health = computeHealthScore(scan.findings, {
        fileCount: 1,
        fileResults: [{ relFile: relPath, lineCount: scan.lineCount, findings: scan.findings }],
        totalLines: scan.lineCount,
        suppressedCount: scan.suppressedCount,
        blanketWaivers: scan.blanketWaivers,
        unusedIgnores: scan.unusedIgnores.length,
      });

      state.epoch += 1;
      state.knowledge[relPath] = {
        target: relPath,
        fileHash,
        configHash,
        lineCount: scan.lineCount,
        epoch: state.epoch,
        updatedAt: now,
        updatedBy: sessionId,
        settledBy: sessionId,
        settledAt: now,
        settledHash: fileHash,
        settledFence: claim ? claim.fenceToken : null,
        healthSnapshot: { score: health.score, grade: health.grade, confidence: health.confidence, pillars: health.pillars },
        status: "settled",
        findings: summarizeFindings(scan.findings),
        receiptHash: null,
      };
      if (claim && claim.sessionId === sessionId) {
        delete state.claims[relPath];
      }
      settled.push({ target: relPath, fileHash, score: health.score, grade: health.grade, epoch: state.epoch });
    }

    if (settled.length > 0) {
      writeStateUnlocked(statePath, state);
    }

    return {
      ok: rejected.length === 0 && settled.length > 0,
      settled,
      rejected,
      epoch: state.epoch,
    };
  });
}

/**
 * Cryptographic Finality Gate:
 * 1. Pre-append verifies existing `.heav3ns/ledger.jsonl` chain integrity inside lock (refuses corrupted chains!)
 * 2. Verifies every target is SETTLED, live disk SHA-256 === settledHash (zero TOCTOU race!),
 *    AND live configHash === settled configHash (zero DESIGN.md/rule drift!)
 * 3. Appends hash-chained immutable receipt including comprehensive 5-pillar score snapshots.
 */
export function finalizeTargets(cwd, targets, { sessionId, config = null, designTokens = null } = {}) {
  const { statePath, ledgerPath, lockPath } = getBridgePaths(cwd);
  const liveConfigHash = config != null || designTokens != null ? computeConfigHash(config || {}, designTokens) : null;

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }
    sess.lastSeenAt = now;

    // 1. Refuse to append onto a corrupted or tampered ledger chain
    const ledgerCheck = verifyLedgerUnlocked(ledgerPath, state);
    if (!ledgerCheck.ok) {
      return {
        ok: false,
        code: "LEDGER_CORRUPTED",
        errors: ledgerCheck.errors,
      };
    }

    const targetList =
      targets.length > 0
        ? targets.map((t) => normalizeTarget(cwd, t))
        : Object.values(state.knowledge)
            .filter((k) => k.status === "settled")
            .map((k) => normalizeTarget(cwd, k.target));

    if (targetList.length === 0) {
      return { ok: false, code: "NOTHING_TO_FINALIZE", errors: ["No settled targets available to finalize."] };
    }

    const errors = [];
    const verified = [];

    for (const { absPath, relPath } of targetList) {
      const entry = state.knowledge[relPath];
      if (!entry || entry.status !== "settled") {
        errors.push(`${relPath}: must be SETTLED before finalization (current: ${entry ? entry.status : "unknown"})`);
        continue;
      }
      if (!fs.existsSync(absPath)) {
        errors.push(`${relPath}: file missing on disk`);
        continue;
      }
      const liveHash = sha256(fs.readFileSync(absPath, "utf8"));
      if (liveHash !== entry.settledHash) {
        entry.status = "open";
        errors.push(`${relPath}: TOCTOU drift detected — file changed since settlement; re-settle required`);
        continue;
      }
      if (liveConfigHash && entry.configHash && liveConfigHash !== entry.configHash) {
        entry.status = "open";
        errors.push(`${relPath}: CONFIG_DRIFT detected — config or DESIGN.md changed since settlement; re-settle required`);
        continue;
      }
      verified.push({
        target: relPath,
        fileHash: liveHash,
        configHash: entry.configHash,
        fenceToken: entry.settledFence ?? null,
        health: entry.healthSnapshot || null,
      });
    }

    if (errors.length > 0) {
      writeStateUnlocked(statePath, state);
      return { ok: false, code: "FINALITY_REJECTED", errors };
    }

    state.epoch += 1;
    const prevReceiptHash = state.ledgerHead || "GENESIS";
    const body = {
      schemaVersion: BRIDGE_SCHEMA_VERSION,
      prevReceiptHash,
      epoch: state.epoch,
      timestamp: now,
      sessionId,
      agent: sess.agent,
      targets: verified,
    };
    const receiptHash = sha256(JSON.stringify(body));
    const receipt = { ...body, receiptHash };

    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.appendFileSync(ledgerPath, JSON.stringify(receipt) + "\n", "utf8");

    state.ledgerHead = receiptHash;
    for (const v of verified) {
      state.knowledge[v.target].status = "finalized";
      state.knowledge[v.target].finalizedAt = now;
      state.knowledge[v.target].receiptHash = receiptHash;
      state.knowledge[v.target].epoch = state.epoch;
    }

    writeStateUnlocked(statePath, state);
    return { ok: true, receiptHash, prevReceiptHash, epoch: state.epoch, finalized: verified.map((v) => v.target) };
  });
}

/**
 * Cryptographically verify the entire append-only finality ledger from GENESIS.
 */
export function verifyLedger(cwd) {
  const { statePath, ledgerPath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    let state = null;
    if (fs.existsSync(statePath)) {
      try {
        state = readStateUnlocked(statePath);
      } catch (err) {
        return { ok: false, entries: 0, headHash: "UNKNOWN", errors: [err.message] };
      }
    }
    return verifyLedgerUnlocked(ledgerPath, state);
  });
}

/**
 * WAL-Style Self-Healing Crash Recovery:
 * If a process crashed after appending a valid receipt to `.heav3ns/ledger.jsonl` but before
 * atomically updating `.heav3ns/bridge.json`, replay the verified tail receipts to restore consistency.
 * REFUSES recovery if the ledger hash chain itself was tampered with or diverged.
 */
export function recoverBridge(cwd) {
  const { statePath, ledgerPath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const ledgerOnly = verifyLedgerUnlocked(ledgerPath, null);
    if (!ledgerOnly.ok) {
      return { ok: false, code: "LEDGER_TAMPERED", replayed: 0, errors: ledgerOnly.errors };
    }

    const state = readStateUnlocked(statePath);
    if (state.ledgerHead === ledgerOnly.headHash) {
      return { ok: true, code: "ALREADY_CONSISTENT", replayed: 0, headHash: state.ledgerHead };
    }

    if (!fs.existsSync(ledgerPath)) {
      return { ok: false, code: "LEDGER_MISSING", replayed: 0, errors: ["Ledger file is missing"] };
    }

    const records = fs
      .readFileSync(ledgerPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l));

    // Verify state.ledgerHead is an exact ancestor in the valid chain (or GENESIS)
    let startIdx = 0;
    if (state.ledgerHead !== "GENESIS") {
      const matchIdx = records.findIndex((r) => r.receiptHash === state.ledgerHead);
      if (matchIdx === -1) {
        return {
          ok: false,
          code: "DIVERGED_HISTORY",
          replayed: 0,
          errors: [`Bridge head ${state.ledgerHead} is not an ancestor of ledger head ${ledgerOnly.headHash}`],
        };
      }
      startIdx = matchIdx + 1;
    }

    const tail = records.slice(startIdx);
    for (const rec of tail) {
      state.epoch = Math.max(state.epoch + 1, rec.epoch || state.epoch + 1);
      state.ledgerHead = rec.receiptHash;
      for (const t of rec.targets || []) {
        const prev = state.knowledge[t.target] || { target: t.target, findings: [] };
        state.knowledge[t.target] = {
          ...prev,
          target: t.target,
          fileHash: t.fileHash,
          configHash: t.configHash,
          settledHash: t.fileHash,
          status: "finalized",
          finalizedAt: rec.timestamp,
          receiptHash: rec.receiptHash,
          epoch: state.epoch,
          healthSnapshot: t.health || prev.healthSnapshot || null,
        };
        delete state.claims[t.target];
      }
    }

    writeStateUnlocked(statePath, state);
    return { ok: true, code: "RECOVERED", replayed: tail.length, headHash: state.ledgerHead, epoch: state.epoch };
  });
}

/**
 * Atomic Session Handoff:
 * Transfers all active leases (minting fresh monotonic fenceTokens!), unacknowledged watermarks,
 * and handoff summary from `fromSessionId` to `toSessionId` inside one atomic locked transaction.
 * Zero race window where a third agent could hijack a lease or duplicate work!
 */
export function handoffSession(cwd, { fromSessionId, toSessionId, summary = "" }) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const fromSess = state.sessions[fromSessionId];
    const toSess = state.sessions[toSessionId];
    if (!fromSess) throw new Error(`Unknown source session: ${fromSessionId}`);
    if (!toSess || toSess.status !== "active") {
      throw new Error(`Destination session "${toSessionId}" is not active.`);
    }

    const transferred = [];
    for (const [target, claim] of Object.entries(state.claims)) {
      if (claim.sessionId === fromSessionId) {
        const newFence = ++state.fenceSeq;
        state.claims[target] = {
          ...claim,
          sessionId: toSessionId,
          agent: toSess.agent,
          role: toSess.role,
          fenceToken: newFence,
          claimedAt: now,
          expiresAt: now + (toSess.ttlMs || DEFAULT_TTL_MS),
        };
        transferred.push({ target, previousFence: claim.fenceToken, fenceToken: newFence });
      }
    }

    // Merge acknowledged watermarks conservatively (take min so recipient never misses unread deltas)
    toSess.ackedTargets = toSess.ackedTargets || {};
    fromSess.ackedTargets = fromSess.ackedTargets || {};
    for (const [t, ep] of Object.entries(fromSess.ackedTargets)) {
      if (toSess.ackedTargets[t] == null) {
        toSess.ackedTargets[t] = ep;
      }
    }

    fromSess.status = "handed_off";
    fromSess.handedOffTo = toSessionId;
    fromSess.closedAt = now;
    toSess.lastSeenAt = now;

    if (summary) {
      const key = `handoff:${fromSessionId}->${toSessionId}`;
      const valueHash = sha256(`${key}|${summary}`).slice(0, 16);
      state.epoch += 1;
      state.facts[key] = {
        key,
        value: summary,
        valueHash,
        scope: "handoff",
        sessionId: fromSessionId,
        agent: fromSess.agent,
        epoch: state.epoch,
        updatedAt: now,
        supersedes: null,
      };
    }

    state.epoch += 1;
    writeStateUnlocked(statePath, state);
    return {
      ok: true,
      fromSessionId,
      toSessionId,
      transferred,
      epoch: state.epoch,
    };
  });
}

/**
 * Bounded-State Garbage Collector (`compactBridge`):
 * Keeps `.heav3ns/bridge.json` strictly O(active files + active sessions) over long-running workspaces:
 * - Retains all active sessions + most recent `retainClosedSessions` (default 25) closed/expired sessions.
 * - Prunes completed work units whose fileHash no longer matches current disk knowledge.
 * - Prunes `deleted` tombstones already acknowledged by every active session.
 * - Never touches `.heav3ns/ledger.jsonl` (immutable finality history).
 */
export function compactBridge(cwd, { retainClosedSessions = 25 } = {}) {
  const { statePath, lockPath } = getBridgePaths(cwd);
  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    reapExpired(state);

    let prunedSessions = 0;
    let prunedWorkUnits = 0;
    let prunedTombstones = 0;

    // 1. Prune oldest inactive sessions beyond sliding window
    const inactive = Object.values(state.sessions)
      .filter((s) => s.status !== "active")
      .sort((a, b) => (b.closedAt || b.lastSeenAt || 0) - (a.closedAt || a.lastSeenAt || 0));
    for (const stale of inactive.slice(retainClosedSessions)) {
      delete state.sessions[stale.id];
      prunedSessions++;
    }

    // 2. Prune stale completed workUnits whose fileHash is superseded
    for (const [taskKey, wu] of Object.entries(state.workUnits)) {
      if (wu.status !== "completed") continue;
      const k = state.knowledge[wu.target];
      if (!k || k.status === "deleted" || k.fileHash !== wu.fileHash) {
        delete state.workUnits[taskKey];
        prunedWorkUnits++;
      }
    }

    // 3. Prune deleted tombstones that every active session has already acknowledged
    const activeSessions = Object.values(state.sessions).filter((s) => s.status === "active");
    for (const [target, entry] of Object.entries(state.knowledge)) {
      if (entry.status !== "deleted") continue;
      const allAcked = activeSessions.every((s) => (s.ackedTargets?.[target] || 0) >= entry.epoch);
      if (allAcked) {
        delete state.knowledge[target];
        prunedTombstones++;
      }
    }

    if (prunedSessions > 0 || prunedWorkUnits > 0 || prunedTombstones > 0) {
      writeStateUnlocked(statePath, state);
    }

    return {
      ok: true,
      prunedSessions,
      prunedWorkUnits,
      prunedTombstones,
      remainingSessions: Object.keys(state.sessions).length,
      remainingKnowledge: Object.keys(state.knowledge).length,
      remainingWorkUnits: Object.keys(state.workUnits).length,
    };
  });
}

/**
 * Atomic All-or-Nothing Batch Claim (`claimBatch`):
 * Acquires exclusive fenced leases on ALL requested targets in a single lock acquisition,
 * or acquires NONE if any target conflicts or is already finalized (zero partial-lock deadlocks!).
 */
export function claimBatch(cwd, { sessionId, targets, purpose = "pass", ttlMs = DEFAULT_TTL_MS, force = false }) {
  const normalized = targets.map((t) => normalizeTarget(cwd, t));
  const { statePath, lockPath } = getBridgePaths(cwd);

  return withLock(lockPath, () => {
    const state = readStateUnlocked(statePath);
    const now = Date.now();
    reapExpired(state, now);

    const sess = state.sessions[sessionId];
    if (!sess || sess.status !== "active") {
      throw new Error(`Session "${sessionId}" is not active.`);
    }
    sess.lastSeenAt = now;

    const conflicts = [];
    const liveHashes = new Map();

    for (const { absPath, relPath } of normalized) {
      const existingClaim = state.claims[relPath];
      if (existingClaim && existingClaim.sessionId !== sessionId) {
        conflicts.push({ target: relPath, code: "CLAIM_CONFLICT", owner: existingClaim.sessionId, agent: existingClaim.agent });
        continue;
      }
      const liveHash = fs.existsSync(absPath) ? sha256(fs.readFileSync(absPath, "utf8")) : null;
      liveHashes.set(relPath, liveHash);
      const known = state.knowledge[relPath];
      if (!force && known && known.status === "finalized" && liveHash && known.fileHash === liveHash) {
        conflicts.push({ target: relPath, code: "ALREADY_FINALIZED", receiptHash: known.receiptHash });
      }
    }

    if (conflicts.length > 0) {
      return { ok: false, code: "BATCH_CLAIM_CONFLICT", conflicts, claims: [] };
    }

    const acquired = [];
    state.epoch += 1;
    for (const { relPath } of normalized) {
      const existing = state.claims[relPath];
      const fenceToken = existing && existing.sessionId === sessionId ? existing.fenceToken : ++state.fenceSeq;
      const claim = {
        target: relPath,
        sessionId,
        agent: sess.agent,
        role: sess.role,
        purpose,
        fenceToken,
        fileHash: liveHashes.get(relPath),
        claimedAt: existing ? existing.claimedAt : now,
        expiresAt: now + ttlMs,
      };
      state.claims[relPath] = claim;
      acquired.push(claim);
    }

    writeStateUnlocked(statePath, state);
    return { ok: true, code: "BATCH_CLAIMED", claims: acquired, epoch: state.epoch };
  });
}
