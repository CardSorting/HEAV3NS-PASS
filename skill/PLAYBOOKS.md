# heav3ns-pass — Command Playbooks

All 22 active design commands, consolidated into five pillars with zero redundancy.

---

## 1. Architect

### `init` — Capture Product Truth (`PRODUCT.md`)
1. Inspect the codebase first (framework, routes, existing copy, platform).
2. Ask only what cannot be inferred: target users, primary user job, tone/constraints, and platform (`web`, `ios`, `android`, `adaptive`).
3. Write `PRODUCT.md` (or bootstrap with `heav3n init`) and never fabricate metrics, testimonials, or unverified claims.

### `document` — Capture Visual System (`DESIGN.md`)
1. Scan existing CSS tokens, Tailwind config, fonts, color values, radii, and component primitives.
2. Document the real system in `DESIGN.md` using the schema in `TOKENS.md`.
3. Verify token alignment with `heav3n check` so future edits detect drift automatically.

### `shape` — Plan UX Before Code
1. Define the surface's **Mode** (`Persuade`, `Operate`, `Read`, `Experience`), primary user goal, information architecture, key states (empty/loading/error/success), and responsive breakpoints.
2. Confirm edge cases and trade-offs concisely before writing implementation code.

### `extract` — Consolidate Repeated Patterns into Design System
1. Audit repeated hard-coded colors, spacings, typography, and one-off UI markup.
2. Promote only genuinely reusable primitives (3+ usages or core brand tokens) into CSS variables / shared components and update `DESIGN.md`.

---

## 2. Steer

### `bolder` — Amplify Safe or Bland Designs
- Diagnose what makes the surface timid (weak scale contrast, washed-out hierarchy, uniform grid).
- Commit to ONE bold focal point: stronger typographic scale, decisive surface contrast, full-bleed real imagery, or asymmetric editorial rhythm.
- Stay grounded in `PRODUCT.md` and pass `heav3n check`.

### `quieter` — Tone Down Loud or Aggressive Designs
- Remove competing accents, ambient glows, heavy shadows, eyebrow pills, and excess animation.
- Consolidate to 1 primary accent + calm neutrals; let whitespace and crisp typography carry hierarchy.

### `distill` — Strip to Essence
- Identify the ONE primary user goal on the surface.
- Cut redundant sections, competing CTAs, nested containers, decorative borders, and filler copy.
- Use progressive disclosure for secondary controls without sacrificing accessibility or essential functionality.

### `colorize` — Bring Strategic Color to a Gray Interface
- Establish a 60/30/10 hierarchy (ground / subtle surface / deliberate accent) in OKLCH or semantic CSS variables.
- Ensure semantic status colors (success, warning, error) pair with non-color cues (icon/text) and pass WCAG 2.1 AA contrast.

### `typeset` — Fix Fonts, Scale, and Hierarchy
- Replace overused default fonts with an intentional pairing suited to the brand.
- Enforce clear scale steps (≥ 1.5× h1-to-body), 60–75ch prose measure, 1.45–1.65 body line-height, `-0.02em` to `-0.03em` display tracking, and `tabular-nums` for numbers.

### `layout` — Fix Spacing, Rhythm, and Alignment
- Establish a consistent spacing scale: tight grouping inside related components, generous separation between sections, more space above headings than below.
- Eliminate card-in-card nesting, horizontal overflow, and monotonous uniform gaps.

### `animate` — Add Purposeful Motion
- Author ONE memorable interaction moment rather than scattering identical fade-ins everywhere.
- Use exponential ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`), GPU-friendly properties (`transform`, `opacity`, `clip-path`), visible resting defaults, and `@media (prefers-reduced-motion: reduce)`.

### `delight` — Add Personality Without Slop
- Elevate high-leverage moments (empty states, completion feedback, micro-copy, tactile focus/hover responses) without slowing task completion or adding decorative clutter.

### `overdrive` — Push Technical & Visual Ambition
- Use only on `Persuade` or `Experience` surfaces where the brief earns it: scroll-linked CSS timelines, spring physics, custom canvas/WebGL shaders, or kinetic typography — always with clean reduced-motion and low-power fallbacks.

---

## 3. Review

### `critique` — Dual-Assessment Design Critique
Follow `RUBRIC.md` strictly:
1. **Assessment A (Unanchored Design Review):** Evaluate design specificity, holistic craft, cognitive load, emotional journey, Nielsen's 10 heuristics (0–4), and persona walkthroughs *before* reading detector output.
2. **Assessment B (Deterministic & Rendered Evidence):** Run `heav3n check --json <target>` and inspect rendered desktop + mobile views.
3. **Synthesize** into one plain-language design-director critique, prioritized by impact, and offer concrete fixes.

### `audit` — 5-Dimension Technical Quality Report
Follow `RUBRIC.md` (or `PLATFORMS.md` for native apps):
- Score **Accessibility**, **Performance**, **Theming**, **Responsive/RTL**, and **Implementation Integrity** (0–4 each, total 0–20).
- Tag every finding `P0` (blocking) through `P3` (polish). Do not modify code during an audit unless asked.

---

## 4. Harden & Finish

### `polish` — Final Quality Pass Before Shipping
Refinement only (never concealed redesign):
1. Triage in order: (1) broken tasks / a11y blockers, (2) missing states, (3) responsive & token drift, (4) visual/motion polish, (5) dead code cleanup.
2. Run `heav3n check --fix <target>`, fix remaining warnings, and verify desktop + mobile + keyboard paths.

### `harden` — Production Resilience, Edge Cases & i18n
- Stress-test with empty data, 200-char strings, missing images, slow/offline networks, permission errors, 200% browser zoom, keyboard-only navigation, and RTL / 35% text expansion.
- Prevent layout shifts, unhandled promise rejections, double-submits, and focus traps.

### `clarify` — Sharpen UX Copy, Labels & Error Messages
- Active voice, plain language, zero marketing buzzwords or hedging.
- Buttons name their exact action ("Save changes", not "Submit").
- Errors name **what happened** and **how to recover**.

### `adapt` — Responsive, Touch & Cross-Device Craft
- Audit mobile (`390×844`), tablet, desktop, and ultrawide viewports; replace `100vh` with `100dvh`; ensure ≥ 44×44px comfortable touch targets (WCAG 2.5.8 ≥ 24×24px minimum).
- Use CSS logical properties (`margin-inline`, `padding-inline`, `text-align: start`) for RTL readiness.

### `optimize` — Diagnose & Fix Frontend Performance
- Eliminate layout thrashing, `transition: all`, broad `will-change`, oversized unoptimized images (add explicit `width`/`height`, `loading="lazy"`, modern formats), and unnecessary client JS/re-renders.

### `onboard` — First-Run Flows & Empty States
- Design empty states that explain the value, show a realistic preview or example, and provide ONE clear primary action to get started.

---

## 5. Iterate

### `live` / `generate` — Rapid Variant Exploration
- When iterating on a specific component or section, generate 2–3 genuinely distinct architectural directions (not mere color swaps), compare them against the surface **Mode** and `heav3n check`, and commit cleanly to the chosen winner.
