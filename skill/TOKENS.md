# heav3ns-pass — Context & Design Tokens (`PRODUCT.md` & `DESIGN.md`)

## `PRODUCT.md` Schema
Keep `PRODUCT.md` concise, factual, and grounded in evidence:
- `## Platform`: `web` | `ios` | `android` | `adaptive`
- `## Users`: Who uses this, in what physical environment, and what task they need to complete.
- `## Product Purpose`: Concrete job-to-be-done (no hype).
- `## Brand Voice & Principles`: Direct, specific personality rules and anti-references.
- `## Accessibility & Quality Bar`: Target WCAG level, supported viewports, and browser/OS floor.

## `DESIGN.md` Schema (Auto-Read by `heav3n check`)
`heav3n check` automatically parses `DESIGN.md` to enforce `design-system-color` and `design-system-font` drift checks:

```markdown
# Design System

## Surface Mode
Operate

## Palette
- Ground: `#f8f9fb`
- Surface: `#ffffff`
- Ink Primary: `#0f172a`
- Ink Muted: `#475569`
- Border: `#cbd5e1`
- Accent: `#0f4c81`

## Typography
- Display Font: `Instrument Sans`
- Body Font: `Instrument Sans`
- Mono Font: `JetBrains Mono`
- Body Size: `16px` (line-height `1.55`, measure `65ch-75ch`)

## Elevation & Radius
- Card Radius: `10px`
- Elevation: 1px border on light ground; subtle directional shadow for popovers only.
```

## OKLCH Color Architecture Best Practices
- Prefer `oklch(L C H)` for perceptual uniformity across light and dark modes.
- Keep neutral text tinted very subtly (`C: 0.005–0.015`) toward the brand hue rather than dead pure gray, while maintaining ≥ 4.5:1 contrast.
- Derive hover/active states by shifting `L` (±0.06) rather than slapping arbitrary opacity overlays.
