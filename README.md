# heav3ns-pass

A distilled, zero-dependency design quality engine, deterministic anti-pattern & WCAG linter, safe auto-fixer, and hyper-consolidated AI agent design skill — compressed and hardened from `impeccable-main` with **99%+ less bloat** and **higher technical capability**.

## What Changed vs. `impeccable-main`

| Dimension | `impeccable-main` | `heav3ns-pass` |
|---|---|---|
| **Footprint** | ~90 MB, 22 Rust crates, 18 duplicated harness trees, 44 reference files | ~80 KB total, **0 external dependencies**, 1 canonical `skill/` tree (6 files) |
| **Runtime** | Requires precompiled binary download or 2–10 min Cargo build | Instant native Node 20+ / Bun ESM execution (< 15ms startup) |
| **Telemetry & Accounts** | Cloud catalog fetch, OAuth/account gating, min-version lockouts | **100% local, offline, private, zero telemetry** |
| **Static Capabilities** | Pattern rules only on source files | Real OKLCH/HSL/RGB/Hex/Tailwind **WCAG 2.1 contrast math**, full a11y + motion + `DESIGN.md` token drift checks |
| **Remediation** | Report-only | Safe deterministic **`--fix`** auto-fixer + `explain <rule>` + interactive **HTML Audit Dashboard** |
| **Multi-Harness Support** | 18 committed copy-pasted folders (42 MB) | On-demand `heav3n skill --harness <claude|cursor|codex|antigravity|gemini|copilot>` |

## Quick Start

```bash
# Scan a directory or file (rich code frames + 0-100 Health Score)
./bin/heav3n.mjs check src/

# Apply safe deterministic auto-fixes in place
./bin/heav3n.mjs check src/ --fix

# Generate a standalone interactive HTML audit dashboard
./bin/heav3n.mjs report src/ --out audit.html

# Inspect any rule's rationale, bad/good examples, and disable syntax
./bin/heav3n.mjs explain low-contrast

# List all deterministic rules (filterable)
./bin/heav3n.mjs rules --category a11y
./bin/heav3n.mjs rules --fixable

# Bootstrap .heav3ns.json, PRODUCT.md, and DESIGN.md
./bin/heav3n.mjs init

# Audit workspace health, tokens, config, and stale ignore directives
./bin/heav3n.mjs doctor

# Fast pre-commit / agent edit-hook mode (immediate-tier rules only)
./bin/heav3n.mjs hook --changed

# Emit a ready-to-drop agent skill for your coding harness
./bin/heav3n.mjs skill --harness claude --out .claude/skills/heav3ns-pass/SKILL.md
```

## Multi-Agent Session Bridge, Reconciliation & Finality

Prevent duplicate/triple work and runaway context leaks across parallel AI sessions:

```bash
# 1. Start a tracked session
heav3n session start --agent claude --role polish --json

# 2. Acquire an exclusive lease on a target (blocks concurrent sessions with CLAIM_CONFLICT)
heav3n claim src/App.tsx --session <id>

# 3. Reconcile workspace knowledge (SHA-256 content-hashed cache — skips unchanged files)
heav3n reconcile src/ --session <id> --json

# 4. Pull bounded, delta-only context since lastAckEpoch (prevents context leak)
heav3n context --session <id> --max-bytes 4096 --json

# 5. Settle (strict live-disk verification gate — rejects if blockers remain)
heav3n settle src/App.tsx --session <id>

# 6. Finalize (TOCTOU-verified hash-chained receipt appended to .heav3ns/ledger.jsonl)
heav3n finalize src/App.tsx --session <id>

# 7. Cryptographically verify the entire finality ledger from GENESIS
heav3n ledger verify
```

## CI Integration

```bash
# GitHub Code Scanning (SARIF 2.1.0)
heav3n check src/ --sarif > heav3ns.sarif || test $? -eq 2

# GitLab Code Quality
heav3n check src/ --gitlab > gl-code-quality.json || test $? -eq 2

# GitHub Actions annotations + minimum score gate
heav3n check src/ --github --min-score 85 --report-unused-ignores
```

Exit codes: `0` clean · `2` findings or below `--min-score` · `1` error.

## Inline Ignores (Backwards-Compatible)

Both `heav3ns-disable*` and `impeccable-disable*` comments are supported across HTML, CSS, and JS/JSX:

```css
/* heav3ns-disable-next-line overused-font: required by brand guidelines */
body { font-family: 'Inter', sans-serif; }
```

Detect stale waivers that no longer suppress any finding with `--report-unused-ignores`.

## Layout

```text
heav3ns-pass/
├── bin/heav3n.mjs                 # Executable CLI entrypoint (heav3n / hp)
├── src/
│   ├── cli.mjs                    # Command router & watch mode
│   ├── engine.mjs                 # Scanner orchestrator, 0-100 health score & auto-fixer
│   ├── color.mjs                  # Hex/RGB/HSL/OKLCH/Tailwind parser & WCAG 2.1 contrast
│   ├── ignores.mjs                # Inline disable directives & unused-ignore tracker
│   ├── config.mjs                 # .heav3ns.json & DESIGN.md token parser
│   ├── scanner.mjs                # Hardened file walker, symlink guard & O(log N) LineIndex
│   ├── reporters.mjs              # Terminal, JSON, SARIF 2.1.0, GitLab, GitHub & HTML dashboard
│   ├── workspace.mjs              # init, doctor, stack detection & dynamic harness emitter
│   ├── index.mjs                  # Programmatic ESM API
│   └── rules/
│       ├── slop.mjs               # 31 AI slop rules
│       ├── quality.mjs            # 15 layout, typography & WCAG contrast rules
│       ├── a11y-motion-tokens.mjs # 14 accessibility, motion, viewport & DESIGN.md drift rules
│       └── index.mjs              # Unified 60-rule registry (7 auto-fixable, 26 immediate-tier)
├── skill/                         # 6 hyper-consolidated canonical skill docs
│   ├── SKILL.md                   # Core principles, 4 modes, Craft Floor & router
│   ├── PLAYBOOKS.md               # All 22 commands across 5 pillars
│   ├── RUBRIC.md                  # Dual-assessment critique & 0-20 audit scorecard
│   ├── PLATFORMS.md               # Web/RTL, Desktop, iOS HIG & Android Material 3
│   ├── TOKENS.md                  # PRODUCT.md & DESIGN.md schemas + OKLCH guide
│   └── AGENTS.md                  # 4 isolated specialist agent roles
└── tests/
    └── heav3ns.test.mjs           # End-to-end & unit regression suite
```
