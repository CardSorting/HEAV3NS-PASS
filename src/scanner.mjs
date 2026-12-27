import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const SCANNABLE_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".jsx",
  ".tsx",
  ".js",
  ".mjs",
  ".ts",
  ".vue",
  ".svelte",
  ".astro",
  ".mdx",
]);

/**
 * Fast O(log N) offset -> { line, column } index + code frame extractor.
 */
export class LineIndex {
  constructor(content) {
    this.content = content;
    this.lineStarts = [0];
    for (let i = 0; i < content.length; i++) {
      if (content.charCodeAt(i) === 10) {
        this.lineStarts.push(i + 1);
      }
    }
  }

  offsetToPos(offset) {
    const clamped = Math.max(0, Math.min(offset, this.content.length));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.lineStarts[mid] <= clamped) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return {
      line: lineIdx + 1,
      column: clamped - this.lineStarts[lineIdx] + 1,
    };
  }

  getLine(lineNum) {
    const idx = lineNum - 1;
    if (idx < 0 || idx >= this.lineStarts.length) return "";
    const start = this.lineStarts[idx];
    const end = idx + 1 < this.lineStarts.length ? this.lineStarts[idx + 1] - 1 : this.content.length;
    return this.content.slice(start, end).replace(/\r$/, "");
  }

  getLineCount() {
    return this.lineStarts.length;
  }
}

/**
 * Length- and newline-preserving comment masker.
 * Replaces comment contents with spaces so rules never false-positive on
 * commented-out code while keeping every offset, line, column, and auto-fix
 * span 100% byte-accurate.
 */
export function maskComments(content, ext) {
  const preserveNewlines = (str) => str.replace(/[^\n\r]/g, " ");
  let out = content;

  if ([".html", ".htm", ".vue", ".svelte", ".astro", ".mdx"].includes(ext)) {
    out = out.replace(/<!--[\s\S]*?-->/g, preserveNewlines);
  }
  if ([".html", ".htm", ".css", ".scss", ".sass", ".less", ".js", ".mjs", ".ts", ".jsx", ".tsx", ".vue", ".svelte", ".astro"].includes(ext)) {
    out = out.replace(/\/\*[\s\S]*?\*\//g, preserveNewlines);
  }
  if ([".js", ".mjs", ".ts", ".jsx", ".tsx", ".scss", ".less"].includes(ext)) {
    // Mask // line comments only when not preceded by ':' (avoids breaking https:// URLs)
    out = out.replace(/(^|[^:\\])\/\/[^\n\r]*/gm, (m, p1) => p1 + preserveNewlines(m.slice(p1.length)));
  }
  return out;
}

function isIgnoredName(name, ignoreSet) {
  if (ignoreSet.has(name)) return true;
  for (const pat of ignoreSet) {
    if (pat.startsWith("*.") && name.endsWith(pat.slice(1))) return true;
  }
  return false;
}

/**
 * Resolve input targets into a deduplicated, sorted list of scannable file paths.
 * Guards against symlink cycles and oversized/binary files.
 */
export function collectFiles(targets, { cwd, ignore = [], maxFileBytes = 2 * 1024 * 1024 } = {}) {
  const ignoreSet = new Set(ignore);
  const visitedDirs = new Set();
  const files = new Set();
  const errors = [];

  const resolvedTargets = targets.length > 0 ? targets : ["."];

  const walk = (absPath, isExplicit = false) => {
    let stat;
    try {
      stat = fs.lstatSync(absPath);
    } catch (err) {
      errors.push({ path: absPath, message: `Cannot access target: ${err.code || err.message}` });
      return;
    }

    if (stat.isSymbolicLink()) {
      try {
        stat = fs.statSync(absPath);
      } catch {
        return; // broken symlink
      }
    }

    if (stat.isDirectory()) {
      const real = fs.realpathSync(absPath);
      if (visitedDirs.has(real)) return;
      visitedDirs.add(real);

      let entries;
      try {
        entries = fs.readdirSync(absPath, { withFileTypes: true });
      } catch (err) {
        errors.push({ path: absPath, message: `Cannot read directory: ${err.code || err.message}` });
        return;
      }

      for (const entry of entries) {
        if (!isExplicit && isIgnoredName(entry.name, ignoreSet)) continue;
        if (isIgnoredName(entry.name, ignoreSet)) continue;
        walk(path.join(absPath, entry.name), false);
      }
      return;
    }

    if (stat.isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      if (!isExplicit && !SCANNABLE_EXTENSIONS.has(ext)) return;
      if (stat.size > maxFileBytes) {
        errors.push({
          path: absPath,
          message: `Skipped file exceeding ${(maxFileBytes / (1024 * 1024)).toFixed(1)}MB limit`,
        });
        return;
      }
      files.add(absPath);
    }
  };

  for (const t of resolvedTargets) {
    const abs = path.resolve(cwd, t);
    walk(abs, true);
  }

  return {
    files: Array.from(files).sort(),
    errors,
  };
}

/**
 * Get git changed or staged files (safe execFileSync with no shell injection).
 */
export function getGitChangedFiles(cwd, { staged = false } = {}) {
  try {
    const args = staged
      ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR"]
      : ["status", "--porcelain"];
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const files = [];
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const rel = staged ? line.trim() : line.slice(3).trim().replace(/^"|"$/g, "");
      if (!rel) continue;
      const abs = path.resolve(cwd, rel);
      const ext = path.extname(abs).toLowerCase();
      if (SCANNABLE_EXTENSIONS.has(ext) && fs.existsSync(abs)) {
        files.push(abs);
      }
    }
    return files;
  } catch {
    return [];
  }
}
