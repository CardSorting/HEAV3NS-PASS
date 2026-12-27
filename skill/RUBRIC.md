# heav3ns-pass — Critique & Audit Rubric

## Part 1: Dual-Assessment Design Critique

### Hard Invariants
1. **Unanchored judgment first:** Complete Assessment A (design review) *before* running `heav3n check` so deterministic lint hits never anchor or bias visual judgment.
2. **Parallel isolation when available:** If your harness supports subagents, run Assessment A and Assessment B in separate isolated subagents and synthesize once both complete. If running inline, state clearly that it was a single-pass review.
3. **Verify behavior in code:** Never judge interactive behavior (submit, toggle, copy, error recovery) from a screenshot alone — trace the actual handler code.

### Assessment A — Design Review

1. **Design Specificity Verdict:** Is this interface unmistakably grounded in this product's world, or could an unrelated product swap the logo and ship it?
2. **Nielsen's 10 Usability Heuristics (Score 0–4 each; mark `n/a` only when genuinely inapplicable to the surface Mode):**
   - `H1` Visibility of system status
   - `H2` Match between system and the real world
   - `H3` User control and freedom
   - `H4` Consistency and standards
   - `H5` Error prevention
   - `H6` Recognition rather than recall
   - `H7` Flexibility and efficiency of use
   - `H8` Aesthetic and minimalist design
   - `H9` Help users recognize, diagnose, and recover from errors
   - `H10` Help and documentation
   - *Scoring:* `0` Broken · `1` Major friction · `2` Partial · `3` Strong · `4` Exemplary. For every heuristic below 4, name the exact fixes required to earn the next point.
3. **Cognitive Load Check:** Flag any decision point presenting > 4 competing visible options, unclear primary CTA, or ungrouped dense walls of controls.
4. **Emotional Journey (Peak-End Rule):** Identify emotional valleys (confusion, friction, anxiety) and verify reassurance at high-stakes moments (destructive actions, payments, publishing).
5. **Persona Walkthrough:** Walk the primary task as (a) a first-time visitor, (b) a returning power user on keyboard, (c) a mobile user on a small screen, plus 1–2 personas from `PRODUCT.md`.

### Assessment B — Deterministic & Rendered Evidence
1. Run `heav3n check --json <target>` (and `--report-unused-ignores`).
2. Inspect rendered desktop (`1440×900`) and mobile (`390×844`) views if browser automation is available; check console errors, broken assets, overflow, and focus order.
3. Separate verified defects from any contextual false positives.

---

## Part 2: 5-Dimension Technical Audit (0–20 Scorecard)

Score each dimension `0–4` and tag every finding `P0`–`P3`:

| # | Dimension | What to Verify |
|---|---|---|
| 1 | **Accessibility** | WCAG 2.1 AA contrast, visible `:focus-visible`, keyboard nav, semantic HTML, ARIA, alt text, form labels, `prefers-reduced-motion` |
| 2 | **Performance** | Layout thrash, `transition: all`, `will-change` overuse, image sizing/lazy loading, bundle bloat, render jank |
| 3 | **Theming & Tokens** | Semantic tokens vs hard-coded values, dark/light contrast parity, adherence to `DESIGN.md` |
| 4 | **Responsive & RTL** | Fluid breakpoints, no horizontal scroll, touch targets (≥ 44px target / ≥ 24px WCAG AA), `100dvh`, logical CSS properties on RTL |
| 5 | **Implementation Integrity** | `heav3n check` Health Score, absence of AI slop tells, dead code, and structural shortcuts |

### Rating Bands
- **18–20** Excellent · **14–17** Good · **10–13** Acceptable · **6–9** Poor · **0–5** Critical.
- **Invariant:** Any open `P0` or `P1` defect caps the rating band at **Acceptable** regardless of numeric score.

### Severity Definitions
- **P0 Blocking:** Prevents task completion, causes data loss, or fails WCAG Level A.
- **P1 Serious:** Major usability, contrast, mobile layout, or broken state defect.
- **P2 Moderate:** Noticeable inconsistency, token drift, or slop tell.
- **P3 Polish:** Micro-refinement to elevate craft.
