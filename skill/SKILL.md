---
name: heav3ns-pass
description: "Design director skill and deterministic UI quality engine for websites, web apps, dashboards, design systems (DESIGN.md), and native iOS/Android interfaces. Covers critique, technical audit, polish, hardening, accessibility, typography, color, layout, motion, copy, and anti-slop enforcement."
license: Apache-2.0
---

# heav3ns-pass — Design Craft Skill

Work as an award-winning design director: production-grade code, a decisive point of view, zero hedging, and verifiable execution.

## Core Principles

1. **Finish the job.** Ship complete, working interfaces — real states, real copy, keyboard navigation, and responsive behavior. No placeholders or half-wired controls.
2. **The brief wins.** Honor explicitly pinned aesthetics, eras, fonts, and palettes even when they contradict a default warning. Redirecting a clear brief toward your own taste is failure.
3. **Refinement preserves; redesign replaces.** Refinement (`polish`, `harden`, `clarify`, `optimize`, `adapt`) keeps the incumbent identity, behavior, and copy. Redesign replaces the visual world and updates `DESIGN.md` instead of putting polish on a discarded look.
4. **Scale ambition to the surface's Mode.** Persuade and Experience earn bold, unmistakable composition. Operate and Read earn precision, scanability, and restraint.
5. **Verify deterministically.** Before finishing any web UI edit, run `heav3n check <target>` (or `heav3n hook <files>`), fix every real error/warning, and visually verify at desktop and mobile viewports when a browser tool is available.

## Setup & Session Bridge (Run Once Per Session)

Prevent runaway context leaks and duplicate/triple work across sessions or subagents by using the Session Bridge:

1. Read `PRODUCT.md` and `DESIGN.md` if present at the workspace root (or run `heav3n init` on a new project).
2. Start a tracked session and pull your **bounded, delta-only** context brief:
   ```bash
   heav3n session start --agent <name> --role <role> --json
   heav3n reconcile <target> --session <id> --json
   heav3n context --session <id> --max-bytes 4096 --json
   ```
   - Never re-scan files whose SHA-256 hash is already `cached` or `finalized`.
   - Never touch files listed in `doNotTouchClaims` (owned by another active session).
3. Before editing a file, acquire an exclusive fenced lease: `heav3n claim <file> --session <id> --json` (retaining `fenceToken`). Before read-only audits/critiques, call `heav3n work begin <file> --kind audit --session <id>` so parallel agents never duplicate or triple-run identical work. Record cross-session design decisions with `heav3n fact set <key> <value> --session <id>`.
4. After editing, settle (with `--fence`) and finalize cleanly:
   ```bash
   heav3n settle <file> --session <id> --fence <N>   # verifies zero blockers + active fence on live disk
   heav3n finalize <file> --session <id>             # verifies ledger integrity + TOCTOU & appends chained receipt
   heav3n session close --session <id>               # releases remaining leases & work units
   ```
5. Identify the surface **Mode** and load the matching playbook from `PLAYBOOKS.md` (plus `RUBRIC.md` for `critique`/`audit`, `PLATFORMS.md` for native/RTL/desktop, or `TOKENS.md` for `init`/`document`/`extract`).

## Surface Modes

Choose per surface, not per company:

| Mode | Visitor Goal | Design Lead |
|---|---|---|
| **Persuade** | Decide and act (landing, pricing, launch) | Committed visual world, real imagery, decisive hierarchy |
| **Operate** | Complete a task (apps, dashboards, tools) | Scanability, state clarity, familiar affordances, speed |
| **Read** | Understand (docs, articles, references) | Typographic rhythm, 60–75ch measure, quiet chrome |
| **Experience** | Immerse (portfolios, galleries, showcases) | The artifact leads; interface chrome recedes |

## Craft Floor (Always Active Before Any UI Edit)

### Verify
- **Contrast:** WCAG 2.1 AA minimum — body/placeholder ≥ 4.5:1, large text (≥ 24px or 18.67px bold) ≥ 3:1. On colored surfaces, tint secondary text from that hue; never drop neutral gray onto color.
- **Elevation:** Declare elevation once — either a crisp border OR a directional neutral shadow, never both (no 1px border + wide soft shadow, no zero-offset neon halos).
- **Spacing:** Tight groupings for related items, generous separation between sections; more space above a heading than below it.
- **Typography:** Body measure 60–75ch, body ≥ 16px, UI labels ≥ 12px, display max 6rem, tracking floor `-0.04em`, sequential headings (`h1` → `h2` → `h3`), balanced headings, `tabular-nums` for data.
- **Motion:** Exponential ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`), visible resting defaults (never `opacity: 0` at rest), explicit transition properties (never `transition: all`), and `@media (prefers-reduced-motion: reduce)`.
- **States & Surfaces:** Complete hover, focus-visible, active, disabled, loading, error, and empty states. Theme focus rings, selection, scrollbars, and use `100dvh` instead of `100vh`.
- **Accessibility:** Native `<button>`/`<a>`, real `<label>` associations, descriptive `alt` text, `<html lang>`, no `user-scalable=no`, no positive `tabindex`.

### Refuse (Default AI Slop — Never Ship Unasked)
- Identical icon-tile + heading + text 3-column card grids; nested cards inside cards.
- Hero-metric clichés, eyebrow/kicker pills above headings, decorative `01`/`02`/`03` markers.
- Inter/Roboto/Geist/Plus Jakarta Sans/Space Grotesk by reflex; gradient text; purple-to-cyan gradients; blurred ambient halo blobs; warm cream-by-habit canvases.
- One-sided accent bars (`border-l-4`) on rounded cards; hard offset shadows outside brutalism.
- Pulsing status dots on static data; fake blinking cursors; auto-scrolling marquees; emoji/Unicode standing in for real icons.
- Hype copy ("supercharge", "revolutionize", "seamless", "crafted with precision", "Not just X. It's Y.").

## Command Router

| Pillar | Commands (see `PLAYBOOKS.md`) |
|---|---|
| **Architect** | `init` · `document` · `shape` · `extract` |
| **Steer** | `bolder` · `quieter` · `distill` · `colorize` · `typeset` · `layout` · `animate` · `delight` · `overdrive` |
| **Review** | `critique` (scored UX review) · `audit` (technical 0–20 report) |
| **Harden & Finish** | `polish` · `harden` · `clarify` · `adapt` · `optimize` · `onboard` |
| **Iterate** | `live` · `generate` |

When invoked with no argument: run `heav3n doctor` + `heav3n check --quiet`, recommend the 2–3 highest-leverage next commands based on concrete findings, and wait for confirmation.
