import fs from "node:fs";
import path from "node:path";
import { loadConfig, loadDesignTokens } from "./config.mjs";
import { collectFiles, getGitChangedFiles } from "./scanner.mjs";
import { scanFiles } from "./engine.mjs";
import { getRule, listRules } from "./rules/index.mjs";
import {
  formatTerminal,
  formatJson,
  formatSarif,
  formatGitLab,
  formatGitHubAnnotations,
  formatHtmlReport,
} from "./reporters.mjs";
import { runInit, runDoctor, emitHarnessSkill } from "./workspace.mjs";
import {
  sessionStart,
  sessionList,
  sessionClose,
  claimTarget,
  releaseTarget,
  workBegin,
  workComplete,
  recordFact,
  listFacts,
  reconcileTargets,
  getContextBrief,
  settleTargets,
  finalizeTargets,
  verifyLedger,
  recoverBridge,
  handoffSession,
  compactBridge,
} from "./bridge.mjs";
import { orchestratePlan, executeAtomicPass } from "./orchestrator.mjs";
import { compareScores } from "./scoring.mjs";

const VERSION = "1.0.0";

const HELP_TEXT = `heav3ns-pass v${VERSION} — Distilled Design Quality Engine & Agent Skill

Usage:
  heav3n <command> [targets...] [options]

Commands:
  check [paths...]      Scan UI files for AI slop, contrast, a11y, motion, and token drift
  report [paths...]     Generate a standalone interactive HTML audit dashboard
  rules                 List all deterministic rules (--category, --fixable, --json)
  explain <rule-id>     Show rationale, bad/good examples, and fix strategy for a rule
  init                  Bootstrap .heav3ns.json, PRODUCT.md, and DESIGN.md
  doctor                Audit workspace health, tokens, config, and stale ignores
  hook [paths...]       Fast immediate-tier scan for pre-commit and AI agent edit hooks
  skill                 Emit consolidated agent skill for any harness (--harness <name>)
  version               Print version

Session Bridge & Finality Commands (Multi-Agent Anti-Duplication & Anti-Leak):
  session start|list|close   Manage tracked agent sessions (--agent, --role, --session)
  claim <target>             Lease a target exclusively + mint monotonic fenceToken (--session <id>)
  release <target>           Release an active lease (--session <id> [--fence <N>])
  work begin|complete        Idempotent work-unit dedup for audits/critiques (--kind, --session, --summary)
  fact set|list              Shared conflict-checked decisions across sessions (--session, --supersedes)
  reconcile [paths...]       Content-hashed delta reconciliation + tombstone deleted files
  context --session <id>     Emit vector-acked, byte-capped delta brief (--max-bytes 4096)
  settle <targets...>        Verify live disk & mark SETTLED (--session <id> [--fence <N>])
  finalize [targets...]      Verify ledger + TOCTOU & append hash-chained receipt (--session <id>)
  plan [paths...]            Reconcile + compute disjoint worker shards (--workers N [--reserve])
  pass [paths...]            Transactional claim -> fix -> ratchet -> settle -> finalize (--session)
  handoff                    Atomically transfer leases + fresh fences (--from <id> --to <id>)
  bridge compact             Prune old closed sessions, superseded work units & acked tombstones
  ledger verify|recover      Verify finality chain from GENESIS or replay tail after crash

Check Options:
  --fix                       Apply safe deterministic auto-fixes in place
  --json                      Output machine-readable JSON
  --sarif                     Output SARIF 2.1.0 (GitHub Code Scanning)
  --gitlab                    Output GitLab Code Quality JSON
  --github                    Output GitHub Actions annotations
  --html <file>               Also write an interactive HTML audit dashboard
  --changed                   Scan only git-modified files
  --staged                    Scan only git-staged files
  --immediate                 Run only high-signal immediate-tier rules
  --rule <id>                 Run a single rule (repeatable)
  --min-score <0-100>         Exit 2 if Health Score falls below threshold
  --baseline <json-file>      Ratchet gate: exit 2 if score or any pillar regressed vs baseline JSON
  --strict                    Treat warnings and advisories as failing (exit 2)
  --report-unused-ignores     Flag inline ignore comments that waive nothing
  --watch                     Re-run automatically when files change
  --quiet                     Print summary scorecard only
  --no-color                  Disable ANSI colors

Exit Codes:
  0  Clean (or within --min-score)
  2  Findings detected (or below --min-score)
  1  Invalid arguments or target read error
`;

function parseArgs(argv) {
  const flags = {
    fix: false,
    json: false,
    sarif: false,
    gitlab: false,
    github: false,
    html: null,
    out: null,
    changed: false,
    staged: false,
    immediate: false,
    strict: false,
    reportUnusedIgnores: false,
    watch: false,
    quiet: false,
    noColor: false,
    force: false,
    fixable: false,
    category: null,
    harness: "universal",
    minScore: null,
    rules: [],
    session: null,
    agent: "agent",
    role: "worker",
    purpose: "edit",
    maxBytes: 4096,
    allowWarnings: false,
    fence: null,
    kind: "audit",
    summary: "",
    supersedes: null,
    scope: "workspace",
    workers: 3,
    reserve: false,
    baseline: null,
    retain: 25,
    from: null,
    to: null,
  };
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--fix") flags.fix = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--sarif") flags.sarif = true;
    else if (arg === "--gitlab") flags.gitlab = true;
    else if (arg === "--github") flags.github = true;
    else if (arg === "--changed") flags.changed = true;
    else if (arg === "--staged") flags.staged = true;
    else if (arg === "--immediate") flags.immediate = true;
    else if (arg === "--strict") flags.strict = true;
    else if (arg === "--report-unused-ignores") flags.reportUnusedIgnores = true;
    else if (arg === "--watch" || arg === "-w") flags.watch = true;
    else if (arg === "--quiet" || arg === "-q") flags.quiet = true;
    else if (arg === "--no-color") flags.noColor = true;
    else if (arg === "--force" || arg === "-f") flags.force = true;
    else if (arg === "--fixable") flags.fixable = true;
    else if (arg === "--html" || arg === "--out" || arg === "-o") {
      const val = argv[++i];
      if (arg === "--html") flags.html = val || ".heav3ns-report.html";
      else flags.out = val;
    } else if (arg === "--category" || arg === "-c") {
      flags.category = argv[++i] || null;
    } else if (arg === "--harness") {
      flags.harness = argv[++i] || "universal";
    } else if (arg === "--min-score") {
      const n = Number(argv[++i]);
      flags.minScore = Number.isFinite(n) ? n : null;
    } else if (arg === "--rule" || arg === "-r") {
      const val = argv[++i];
      if (val) flags.rules.push(val);
    } else if (arg === "--session" || arg === "-s") {
      flags.session = argv[++i] || null;
    } else if (arg === "--agent") {
      flags.agent = argv[++i] || "agent";
    } else if (arg === "--role") {
      flags.role = argv[++i] || "worker";
    } else if (arg === "--purpose") {
      flags.purpose = argv[++i] || "edit";
    } else if (arg === "--max-bytes") {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 256) flags.maxBytes = n;
    } else if (arg === "--allow-warnings") {
      flags.allowWarnings = true;
    } else if (arg === "--fence") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n > 0) flags.fence = n;
    } else if (arg === "--kind") {
      flags.kind = argv[++i] || "audit";
    } else if (arg === "--summary") {
      flags.summary = argv[++i] || "";
    } else if (arg === "--supersedes") {
      flags.supersedes = argv[++i] || null;
    } else if (arg === "--scope") {
      flags.scope = argv[++i] || "workspace";
    } else if (arg === "--workers") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1) flags.workers = n;
    } else if (arg === "--reserve") {
      flags.reserve = true;
    } else if (arg === "--baseline") {
      flags.baseline = argv[++i] || null;
    } else if (arg === "--retain") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 0) flags.retain = n;
    } else if (arg === "--from") {
      flags.from = argv[++i] || null;
    } else if (arg === "--to") {
      flags.to = argv[++i] || null;
    } else if (arg === "-h" || arg === "--help") {
      positionals.unshift("help");
    } else if (arg === "-v" || arg === "--version") {
      positionals.unshift("version");
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return { command: positionals[0] || "help", targets: positionals.slice(1), flags };
}

export async function runCli(argv, { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr.write(`Error: ${err.message}\nRun \`heav3n help\` for usage.\n`);
    return 1;
  }

  const { command, targets, flags } = parsed;
  const useColor = !flags.noColor && !env.NO_COLOR && (Boolean(stdout.isTTY) || Boolean(env.FORCE_COLOR));

  if (command === "help") {
    stdout.write(HELP_TEXT);
    return 0;
  }

  if (command === "version") {
    stdout.write(`heav3ns-pass ${VERSION}\n`);
    return 0;
  }

  if (command === "rules") {
    const rules = listRules({ category: flags.category, fixableOnly: flags.fixable });
    if (flags.json) {
      stdout.write(JSON.stringify(rules.map(({ run, appliesTo, ...meta }) => meta), null, 2) + "\n");
      return 0;
    }
    stdout.write(`heav3ns-pass rules (${rules.length})\n\n`);
    for (const r of rules) {
      const fixTag = r.fixable ? " [fixable]" : "";
      stdout.write(`  ${r.id.padEnd(30)} ${r.category.padEnd(9)} ${r.severity.padEnd(9)} ${r.name}${fixTag}\n`);
    }
    return 0;
  }

  if (command === "explain") {
    const id = targets[0];
    if (!id) {
      stderr.write("Usage: heav3n explain <rule-id>\n");
      return 1;
    }
    const rule = getRule(id);
    if (!rule) {
      stderr.write(`Unknown rule: "${id}". Run \`heav3n rules\` to list all rules.\n`);
      return 1;
    }
    stdout.write(
      [
        `# ${rule.id} — ${rule.name}`,
        `Category: ${rule.category} | Severity: ${rule.severity} | Fixable: ${rule.fixable ? "yes (--fix)" : "no"} | Immediate tier: ${rule.immediate ? "yes" : "no"}`,
        "",
        "## Why it matters",
        rule.description,
        rule.rationale,
        "",
        "## Avoid",
        `  ${rule.bad}`,
        "",
        "## Prefer",
        `  ${rule.good}`,
        "",
        "## Inline waiver (only when genuinely justified)",
        `  /* heav3ns-disable-next-line ${rule.id}: <reason> */`,
        "",
      ].join("\n")
    );
    return 0;
  }

  if (command === "init") {
    const res = runInit(cwd, { force: flags.force });
    stdout.write(`heav3ns-pass init (${res.stack.platform} / ${res.stack.framework})\n`);
    if (res.created.length) stdout.write(`  Created: ${res.created.join(", ")}\n`);
    if (res.skipped.length) stdout.write(`  Kept existing: ${res.skipped.join(", ")} (use --force to overwrite)\n`);
    return 0;
  }

  if (command === "doctor") {
    const res = runDoctor(cwd);
    stdout.write(`heav3ns-pass doctor (${res.stack.platform} / ${res.stack.framework} / ${res.stack.packageManager})\n\n`);
    let hasFail = false;
    for (const c of res.checks) {
      const icon = c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗";
      if (c.status === "fail") hasFail = true;
      stdout.write(`  [${icon}] ${c.name.padEnd(20)} ${c.detail}\n`);
    }
    stdout.write("\n");
    return hasFail ? 2 : 0;
  }

  if (command === "skill") {
    const out = emitHarnessSkill(flags.harness);
    if (flags.out) {
      const dest = path.resolve(cwd, flags.out);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, out, "utf8");
      stdout.write(`Wrote ${flags.harness} skill to ${path.relative(cwd, dest)}\n`);
    } else {
      stdout.write(out);
    }
    return 0;
  }

  // ── Session Bridge, Reconciliation, Settlement & Finality Commands ─────────
  if (command === "session") {
    const sub = targets[0] || "list";
    try {
      if (sub === "start") {
        const res = sessionStart(cwd, { agent: flags.agent, role: flags.role });
        stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : `Session started: ${res.sessionId} (epoch ${res.epoch}, active: ${res.activeSessions}, claims: ${res.activeClaims})\n`);
        return 0;
      }
      if (sub === "list") {
        const res = sessionList(cwd);
        if (flags.json) {
          stdout.write(JSON.stringify(res, null, 2) + "\n");
        } else {
          stdout.write(`Bridge epoch ${res.epoch} · ledger ${res.ledgerHead.slice(0, 12)} · targets: ${res.summary.open} open, ${res.summary.settled} settled, ${res.summary.finalized} finalized\n`);
          for (const s of res.sessions) {
            stdout.write(`  [${s.status}] ${s.id} (${s.agent}/${s.role}) ackEpoch=${s.lastAckEpoch}\n`);
          }
          if (res.claims.length) {
            stdout.write("Active claims:\n");
            for (const c of res.claims) stdout.write(`  ${c.target} -> ${c.sessionId} (${c.agent}: ${c.purpose})\n`);
          }
        }
        return 0;
      }
      if (sub === "close") {
        const sid = flags.session || targets[1];
        if (!sid) { stderr.write("Usage: heav3n session close --session <id>\n"); return 1; }
        const res = sessionClose(cwd, { sessionId: sid });
        stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : `Session closed: ${res.sessionId} (released ${res.released.length} claim(s))\n`);
        return 0;
      }
      stderr.write(`Unknown session action: ${sub}. Use start | list | close.\n`);
      return 1;
    } catch (err) {
      stderr.write(`Session error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "claim") {
    if (!flags.session || !targets[0]) {
      stderr.write("Usage: heav3n claim <target> --session <id> [--purpose <text>] [--force]\n");
      return 1;
    }
    try {
      const res = claimTarget(cwd, { sessionId: flags.session, target: targets[0], purpose: flags.purpose, force: flags.force });
      stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : res.ok
        ? `CLAIMED ${res.claim.target} by ${res.claim.sessionId} (fence=${res.fenceToken}, epoch=${res.epoch})\n`
        : `${res.code}: ${res.target}${res.owner ? ` (owned by ${res.owner.sessionId} / ${res.owner.agent}, fence=${res.owner.fenceToken})` : ""}\n`);
      return res.ok ? 0 : 2;
    } catch (err) {
      stderr.write(`Claim error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "release") {
    if (!flags.session || !targets[0]) {
      stderr.write("Usage: heav3n release <target> --session <id> [--fence <N>]\n");
      return 1;
    }
    try {
      const res = releaseTarget(cwd, { sessionId: flags.session, target: targets[0], fenceToken: flags.fence });
      stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : res.ok ? `Released ${res.target}\n` : `${res.code}: ${res.target}\n`);
      return res.ok ? 0 : 2;
    } catch (err) {
      stderr.write(`Release error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "work") {
    const sub = targets[0];
    try {
      if (sub === "begin") {
        if (!flags.session || !targets[1]) {
          stderr.write("Usage: heav3n work begin <target> --session <id> [--kind audit|critique|polish]\n");
          return 1;
        }
        const config = loadConfig(cwd);
        const designTokens = loadDesignTokens(cwd, config.designDoc);
        const res = workBegin(cwd, { sessionId: flags.session, kind: flags.kind, target: targets[1], config, designTokens });
        stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : `${res.code} ${res.taskKey || ""} (${res.target})\n`);
        return res.ok ? 0 : 2;
      }
      if (sub === "complete") {
        if (!flags.session || !targets[1]) {
          stderr.write("Usage: heav3n work complete <taskKey> --session <id> [--summary <text>]\n");
          return 1;
        }
        const res = workComplete(cwd, { sessionId: flags.session, taskKey: targets[1], summary: flags.summary });
        stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : `${res.code} ${res.taskKey}\n`);
        return res.ok ? 0 : 2;
      }
      stderr.write("Usage: heav3n work begin|complete ...\n");
      return 1;
    } catch (err) {
      stderr.write(`Work error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "fact") {
    const sub = targets[0] || "list";
    try {
      if (sub === "list") {
        const facts = listFacts(cwd);
        if (flags.json) stdout.write(JSON.stringify(facts, null, 2) + "\n");
        else {
          stdout.write(`Shared facts (${facts.length})\n`);
          for (const f of facts) stdout.write(`  ${f.key} = ${f.value} [${f.valueHash} by ${f.agent}]\n`);
        }
        return 0;
      }
      if (sub === "set") {
        if (!flags.session || !targets[1] || !targets[2]) {
          stderr.write("Usage: heav3n fact set <key> <value> --session <id> [--supersedes <hash>]\n");
          return 1;
        }
        const res = recordFact(cwd, {
          sessionId: flags.session,
          key: targets[1],
          value: targets.slice(2).join(" "),
          scope: flags.scope,
          supersedes: flags.supersedes,
        });
        stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : `${res.code}: ${targets[1]}\n`);
        return res.ok ? 0 : 2;
      }
      stderr.write("Usage: heav3n fact set|list ...\n");
      return 1;
    } catch (err) {
      stderr.write(`Fact error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "reconcile") {
    try {
      const config = loadConfig(cwd);
      const designTokens = loadDesignTokens(cwd, config.designDoc);
      const collected = collectFiles(targets, { cwd, ignore: config.ignore, maxFileBytes: config.maxFileBytes });
      const res = reconcileTargets(cwd, collected.files, { sessionId: flags.session, config, designTokens });
      if (flags.json) {
        stdout.write(JSON.stringify(res, null, 2) + "\n");
      } else {
        stdout.write(`Reconciled (epoch ${res.epoch}): ${res.cacheHits} cached, ${res.scannedCount} scanned, ${res.driftReopened} drift-reopened\n`);
        for (const r of res.results) {
          if (r.action !== "cached") {
            stdout.write(`  [${r.action}] ${r.target} (${r.status}) +${r.delta.added.length} added, -${r.delta.resolved.length} resolved, ${r.delta.persisting.length} persisting\n`);
          }
        }
      }
      return 0;
    } catch (err) {
      stderr.write(`Reconcile error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "context") {
    if (!flags.session) {
      stderr.write("Usage: heav3n context --session <id> [--max-bytes 4096] [--json]\n");
      return 1;
    }
    try {
      const brief = getContextBrief(cwd, { sessionId: flags.session, maxBytes: flags.maxBytes });
      if (flags.json) {
        stdout.write(JSON.stringify(brief, null, 2) + "\n");
      } else {
        stdout.write(`Context Brief (${brief.sessionId}) epoch ${brief.fromEpoch} -> ${brief.toEpoch} · ledger ${brief.ledgerHead.slice(0, 12)}\n`);
        stdout.write(`  Knowledge: ${brief.summary.open} open, ${brief.summary.settled} settled, ${brief.summary.finalized} finalized\n`);
        if (brief.doNotTouchClaims.length) {
          stdout.write(`  Do-Not-Touch Claims: ${brief.doNotTouchClaims.map((c) => `${c.target} (${c.agent})`).join(", ")}\n`);
        }
        stdout.write(`  Delta targets: ${brief.deltas.length}${brief.truncated ? " (budget-capped)" : ""}\n`);
        for (const d of brief.deltas) {
          stdout.write(`    - ${d.target} [${d.status}] ${d.findings.length} finding(s)\n`);
        }
      }
      return 0;
    } catch (err) {
      stderr.write(`Context error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "settle") {
    if (!flags.session || targets.length === 0) {
      stderr.write("Usage: heav3n settle <targets...> --session <id> [--fence <N>] [--allow-warnings]\n");
      return 1;
    }
    try {
      const config = loadConfig(cwd);
      const designTokens = loadDesignTokens(cwd, config.designDoc);
      const res = settleTargets(cwd, targets, {
        sessionId: flags.session,
        config,
        designTokens,
        allowWarnings: flags.allowWarnings,
        fenceToken: flags.fence,
      });
      stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : res.ok
        ? `SETTLED ${res.settled.length} target(s) at epoch ${res.epoch}\n`
        : `SETTLEMENT REJECTED: ${res.rejected.map((r) => `${r.target} (${r.code})`).join(", ")}\n`);
      return res.ok ? 0 : 2;
    } catch (err) {
      stderr.write(`Settle error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "finalize") {
    if (!flags.session) {
      stderr.write("Usage: heav3n finalize [targets...] --session <id>\n");
      return 1;
    }
    try {
      const config = loadConfig(cwd);
      const designTokens = loadDesignTokens(cwd, config.designDoc);
      const res = finalizeTargets(cwd, targets, { sessionId: flags.session, config, designTokens });
      stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : res.ok
        ? `FINALIZED ${res.finalized.length} target(s) · receipt ${res.receiptHash.slice(0, 16)} (epoch ${res.epoch})\n`
        : `${res.code}: ${res.errors.join("; ")}\n`);
      return res.ok ? 0 : 2;
    } catch (err) {
      stderr.write(`Finalize error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "plan") {
    try {
      const config = loadConfig(cwd);
      const designTokens = loadDesignTokens(cwd, config.designDoc);
      const collected = collectFiles(targets, { cwd, ignore: config.ignore, maxFileBytes: config.maxFileBytes });
      const plan = orchestratePlan(cwd, collected.files, {
        sessionId: flags.session,
        maxWorkers: flags.workers,
        reserve: flags.reserve,
        config,
        designTokens,
      });
      if (flags.json) {
        stdout.write(JSON.stringify(plan, null, 2) + "\n");
      } else {
        stdout.write(
          `Orchestration Plan (epoch ${plan.epoch}) · Health ${plan.health.score}/100 (${plan.health.grade}) · ${plan.actionableCount} actionable across ${plan.shards.length} disjoint shard(s)${flags.reserve ? " [RESERVED]" : ""}\n`
        );
        stdout.write(
          `  Skipped: ${plan.skipped.finalized.length} finalized, ${plan.skipped.claimedByOther.length} claimed-by-other, ${plan.skipped.clean.length} clean\n`
        );
        for (const s of plan.shards) {
          const sessTag = s.workerSessionId ? ` session=${s.workerSessionId}` : "";
          stdout.write(`  [${s.workerId}${sessTag}] load=${s.totalLoad} (${s.totalErrors}E/${s.totalWarnings}W): ${s.targets.map((t) => t.target).join(", ")}\n`);
        }
      }
      return 0;
    } catch (err) {
      stderr.write(`Plan error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "pass") {
    if (!flags.session) {
      stderr.write("Usage: heav3n pass [paths...] --session <id> [--fix] [--allow-warnings]\n");
      return 1;
    }
    try {
      const config = loadConfig(cwd);
      const designTokens = loadDesignTokens(cwd, config.designDoc);
      const collected = collectFiles(targets, { cwd, ignore: config.ignore, maxFileBytes: config.maxFileBytes });
      const res = executeAtomicPass(cwd, collected.files, {
        sessionId: flags.session,
        fix: flags.fix,
        allowWarnings: flags.allowWarnings,
        config,
        designTokens,
      });
      stdout.write(
        flags.json
          ? JSON.stringify(res, null, 2) + "\n"
          : res.ok
          ? `ATOMIC PASS FINALIZED ${res.finalized.length} target(s) · ${res.beforeHealth.score}->${res.afterHealth.score} (${res.regression.verdict}) · receipt ${res.receiptHash.slice(0, 16)}\n`
          : `ATOMIC PASS STOPPED (${res.code})\n`
      );
      return res.ok ? 0 : 2;
    } catch (err) {
      stderr.write(`Pass error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "bridge") {
    const sub = targets[0] || "compact";
    if (sub === "compact") {
      const res = compactBridge(cwd, { retainClosedSessions: flags.retain });
      stdout.write(
        flags.json
          ? JSON.stringify(res, null, 2) + "\n"
          : `Bridge compacted: pruned ${res.prunedSessions} sessions, ${res.prunedWorkUnits} work units, ${res.prunedTombstones} tombstones\n`
      );
      return 0;
    }
    stderr.write(`Unknown bridge subcommand: ${sub}. Use compact.\n`);
    return 1;
  }

  if (command === "handoff") {
    if (!flags.from || !flags.to) {
      stderr.write("Usage: heav3n handoff --from <sessionId> --to <sessionId> [--summary <text>]\n");
      return 1;
    }
    try {
      const res = handoffSession(cwd, { fromSessionId: flags.from, toSessionId: flags.to, summary: flags.summary });
      stdout.write(
        flags.json
          ? JSON.stringify(res, null, 2) + "\n"
          : `Handed off ${res.transferred.length} lease(s) from ${res.fromSessionId} -> ${res.toSessionId} (epoch ${res.epoch})\n`
      );
      return 0;
    } catch (err) {
      stderr.write(`Handoff error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "ledger") {
    const sub = targets[0] || "verify";
    if (sub === "recover") {
      const res = recoverBridge(cwd);
      stdout.write(
        flags.json
          ? JSON.stringify(res, null, 2) + "\n"
          : res.ok
          ? `Ledger recovery: ${res.code} (replayed ${res.replayed} receipt(s), head ${res.headHash.slice(0, 16)})\n`
          : `Recovery REFUSED (${res.code}): ${res.errors.join("; ")}\n`
      );
      return res.ok ? 0 : 2;
    }
    const res = verifyLedger(cwd);
    stdout.write(flags.json ? JSON.stringify(res, null, 2) + "\n" : res.ok
      ? `Ledger OK (${res.entries} receipts, head ${res.headHash.slice(0, 16)})\n`
      : `Ledger INVALID: ${res.errors.join("; ")}\n`);
    return res.ok ? 0 : 2;
  }

  if (command === "check" || command === "detect" || command === "report" || command === "hook") {
    let config;
    try {
      config = loadConfig(cwd);
    } catch (err) {
      stderr.write(`Config error: ${err.message}\n`);
      return 1;
    }

    const designTokens = loadDesignTokens(cwd, config.designDoc);
    const isHook = command === "hook";
    const isReport = command === "report";

    const executeOnce = () => {
      let files;
      let targetErrors = [];

      if (flags.changed || flags.staged) {
        files = getGitChangedFiles(cwd, { staged: flags.staged });
      } else {
        const collected = collectFiles(targets, {
          cwd,
          ignore: config.ignore,
          maxFileBytes: config.maxFileBytes,
        });
        files = collected.files;
        targetErrors = collected.errors;
      }

      if (targetErrors.length > 0 && files.length === 0) {
        for (const e of targetErrors) stderr.write(`Error: ${e.path}: ${e.message}\n`);
        if (flags.sarif) {
          stdout.write(formatSarif({ findings: [] }, { cwd, env, executionSuccessful: false }));
        }
        return 1;
      }

      const result = scanFiles(files, {
        cwd,
        config,
        designTokens,
        fix: flags.fix,
        immediateOnly: flags.immediate || isHook,
        onlyRules: flags.rules.length ? new Set(flags.rules) : null,
        reportUnusedIgnores: flags.reportUnusedIgnores,
      });

      if (flags.json) {
        stdout.write(formatJson(result));
      } else if (flags.sarif) {
        stdout.write(formatSarif(result, { cwd, env, executionSuccessful: targetErrors.length === 0 }));
      } else if (flags.gitlab) {
        if (targetErrors.length > 0) {
          for (const e of targetErrors) stderr.write(`Error: ${e.path}: ${e.message}\n`);
          return 1;
        }
        stdout.write(formatGitLab(result, { cwd, env }));
      } else if (flags.github) {
        stdout.write(formatGitHubAnnotations(result));
      } else if (!isReport) {
        stdout.write(formatTerminal(result, { color: useColor, quiet: flags.quiet }));
      }

      const htmlDest = isReport ? flags.out || flags.html || ".heav3ns-report.html" : flags.html;
      if (htmlDest) {
        const absHtml = path.resolve(cwd, htmlDest);
        fs.writeFileSync(absHtml, formatHtmlReport(result), "utf8");
        stdout.write(`Wrote interactive HTML audit dashboard to ${path.relative(cwd, absHtml)}\n`);
      }

      const minScore = flags.minScore ?? config.minScore;
      const belowMin = minScore != null && result.health.score < minScore;

      let regressedVsBaseline = false;
      if (flags.baseline) {
        const basePath = path.resolve(cwd, flags.baseline);
        const baseRaw = JSON.parse(fs.readFileSync(basePath, "utf8"));
        const baseHealth = baseRaw.health || baseRaw;
        const cmp = compareScores(baseHealth, result.health);
        if (cmp.regressed) {
          regressedVsBaseline = true;
          if (!flags.json) {
            stderr.write(
              `Baseline regression detected: ${cmp.beforeScore} -> ${cmp.afterScore} (${cmp.scoreDelta >= 0 ? "+" : ""}${cmp.scoreDelta}) · regressed pillars: ${cmp.regressedPillars.map((p) => `${p.pillar} (${p.before}->${p.after})`).join(", ") || "score"}\n`
            );
          }
        }
      }

      const hasBlocking = flags.strict
        ? result.findings.length > 0
        : result.bySeverity.error > 0 || result.bySeverity.warning > 0;

      if (targetErrors.length > 0) return 1;
      if (hasBlocking || belowMin || regressedVsBaseline) return 2;
      return 0;
    };

    const code = executeOnce();

    if (flags.watch) {
      stdout.write("\nWatching for changes (Ctrl+C to stop)…\n");
      const watchTarget = targets[0] ? path.resolve(cwd, targets[0]) : cwd;
      let timer = null;
      fs.watch(watchTarget, { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stdout.write("\n--- Re-scanning ---\n");
          executeOnce();
        }, 180);
      });
      // Keep process alive until SIGINT
      await new Promise(() => {});
    }

    return code;
  }

  stderr.write(`Unknown command: "${command}". Run \`heav3n help\` for usage.\n`);
  return 1;
}
