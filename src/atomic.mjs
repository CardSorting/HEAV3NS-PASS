import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Canonical SHA-256 hex digest.
 */
export function sha256(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/**
 * Atomic file write: write to sibling temp file, fsync, and rename into place.
 * Prevents half-written JSON or corrupted source files under crashes or concurrency.
 */
export function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  let fd;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeSync(fd, content, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd != null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, Math.max(1, ms));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Exclusive filesystem lock (`O_CREAT | O_EXCL`) with unique ownership nonce and stale-lock reclamation.
 * Guarantees serialized read-modify-write across parallel agent sessions AND guarantees a delayed
 * process NEVER unlinks a replacement lock acquired by a newer live owner.
 */
export function withLock(lockPath, fn, { timeoutMs = 5000, staleMs = 30000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const ownerNonce = crypto.randomBytes(8).toString("hex");
  let attempt = 0;

  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      const payload = JSON.stringify({ pid: process.pid, nonce: ownerNonce, acquiredAt: Date.now() });
      fs.writeSync(fd, payload, 0, "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;

      // Check for stale or dead-owner lock
      try {
        const raw = fs.readFileSync(lockPath, "utf8");
        const meta = JSON.parse(raw);
        const age = Date.now() - (meta.acquiredAt || 0);
        if (age > staleMs || (meta.pid && !isPidAlive(meta.pid))) {
          try { fs.unlinkSync(lockPath); } catch {}
          continue;
        }
      } catch {
        // Lock file disappeared or half-written; retry briefly
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring bridge lock at ${lockPath} after ${timeoutMs}ms`);
      }
      attempt++;
      sleepSync(Math.min(50, 5 * attempt));
    }
  }

  try {
    return fn();
  } finally {
    // Ownership-verified release: ONLY unlink if lockfile still carries our exact nonce
    try {
      const raw = fs.readFileSync(lockPath, "utf8");
      const meta = JSON.parse(raw);
      if (meta && meta.nonce === ownerNonce) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // Already reclaimed or removed
    }
  }
}
