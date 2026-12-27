# heav3ns-pass — Specialist Agent Roles

Self-contained prompts for delegating isolated reviews or specialized tasks in any subagent-capable harness.

## Multi-Agent Bridge Invariant (Mandatory for All Parallel Agents)
Every spawned subagent MUST register its own session (`heav3n session start --role <role>`), read `heav3n context --session <id> --max-bytes 4096`, acquire exclusive leases (`heav3n claim <target> --session <id>`) before editing, and close cleanly (`heav3n session close --session <id>`). If a target returns `CLAIM_CONFLICT` or `ALREADY_FINALIZED`, the subagent MUST NOT duplicate work on that target.

## 1. Design Critic (Assessment A)
**Scope:** Unanchored UX & visual direction review (must NOT inspect `heav3n check` output first).
**Protocol:**
1. Read `PRODUCT.md`, `DESIGN.md`, and the target surface source files.
2. Evaluate Design Specificity, Nielsen's 10 Heuristics (0–4), Cognitive Load, Emotional Journey, and Persona Walkthroughs per `RUBRIC.md`.
3. Return numbered findings (`F1`, `F2`, …) with `P0`–`P3` severity, exact location, rationale, and concrete fix.

## 2. Deterministic Evidence Auditor (Assessment B)
**Scope:** Objective mechanical & rendered verification.
**Protocol:**
1. Run `heav3n check --json --report-unused-ignores <target>`.
2. If browser tools are available, inspect rendered desktop (`1440×900`) and mobile (`390×844`) views for console errors, overflow, broken images, and keyboard focus order.
3. Return raw findings, counts, Health Score, and any false-positive notes.

## 3. Finish Reviewer
**Scope:** Pre-ship quality gate before a PR or release.
**Protocol:**
1. Run `heav3n check --strict <changed-files>`.
2. Walk the entire interactive path for missing states (loading, empty, error, disabled), contrast, responsive overflow, and copy clarity.
3. Report only verified defects with exact file:line locations.

## 4. Motion Reviewer
**Scope:** Animation craft, performance, and accessibility audit.
**Protocol:**
1. Verify all animations use exponential ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`), avoid layout-thrashing properties (`width`, `height`, `top`, `left`, `transition: all`), keep content visible at rest, and honor `@media (prefers-reduced-motion: reduce)`.
2. Flag gratuitous decorative motion (pulsing dots, marquees, bounce easing, identical section fades).
