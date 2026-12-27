import { parseColor, toHex } from "../color.mjs";

const MARKUP_EXTS = new Set([".html", ".htm", ".jsx", ".tsx", ".vue", ".svelte", ".astro", ".mdx"]);
const STYLE_EXTS = new Set([".css", ".scss", ".sass", ".less"]);
const ALL_UI_EXTS = new Set([...MARKUP_EXTS, ...STYLE_EXTS, ".js", ".mjs", ".ts"]);

function addRegexFindings(ctx, re, makeFinding) {
  re.lastIndex = 0;
  let m;
  let count = 0;
  while ((m = re.exec(ctx.content)) !== null) {
    if (++count > 200) break;
    const res = makeFinding(m);
    if (res) ctx.report({ offset: m.index, length: m[0].length, ...res });
    if (m[0].length === 0) re.lastIndex++;
  }
}

export const A11Y_MOTION_TOKEN_RULES = [
  // ── Accessibility (WCAG 2.1 AA+) ───────────────────────────────────────────
  {
    id: "focus-outline-removed",
    name: "Focus outline removed without replacement",
    category: "a11y",
    severity: "error",
    immediate: true,
    description: "Removing `outline: none` or `outline: 0` without a visible `:focus-visible` indicator breaks keyboard navigation.",
    rationale: "WCAG 2.4.7 requires a clearly visible keyboard focus indicator on every interactive control.",
    bad: "button:focus { outline: none; }",
    good: "button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /outline\s*:\s*(?:none|0)\s*(?:!important)?\s*[;}\n]/gi, (m) => {
        // Look ahead ~200 chars in same rule block for box-shadow or focus-visible
        const window = ctx.content.slice(m.index, m.index + 240);
        if (/box-shadow\s*:(?!\s*none)/i.test(window) || /ring-/i.test(window)) return null;
        return {
          message: "`outline: none/0` removes keyboard focus visibility without a replacement ring or shadow.",
        };
      });
      addRegexFindings(ctx, /\bfocus:outline-none\b/g, (m) => {
        const line = ctx.lineIndex.getLine(ctx.lineIndex.offsetToPos(m.index).line);
        if (/\bfocus(?:-visible)?:ring\b/.test(line) || /\bfocus-visible:outline\b/.test(line)) return null;
        return {
          message: "Tailwind `focus:outline-none` used without a `focus-visible:ring` replacement.",
        };
      });
    },
  },
  {
    id: "missing-alt-text",
    name: "Image missing alt attribute",
    category: "a11y",
    severity: "error",
    immediate: true,
    description: "Every `<img>` element must have an `alt` attribute (empty `alt=\"\"` for decorative images).",
    rationale: "Screen readers announce the raw filename or URL when `alt` is omitted.",
    bad: "<img src=\"/hero.webp\" />",
    good: "<img src=\"/hero.webp\" alt=\"Workspace dashboard overview\" />",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<img\b(?![^>]*\balt\s*=)[^>]*>/gi, () => ({
        message: "`<img>` element is missing an `alt` attribute. Add descriptive text or `alt=\"\"` if decorative.",
      }));
    },
  },
  {
    id: "non-semantic-click",
    name: "Non-semantic clickable element",
    category: "a11y",
    severity: "error",
    immediate: true,
    description: "`<div>` or `<span>` with click handlers lack keyboard focus, Enter/Space activation, and button semantics.",
    rationale: "Use native `<button type=\"button\">` or `<a href>` so keyboard and assistive tech work out of the box.",
    bad: "<div onClick={handleSave}>Save</div>",
    good: "<button type=\"button\" onClick={handleSave}>Save</button>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<(?:div|span)\b([^>]*\b(?:onClick|onclick|@click|on:click)\s*=[^>]*)>/gi, (m) => {
        const attrs = m[1];
        if (/\brole=["'](?:button|link|tab|menuitem|option)["']/i.test(attrs) && /\btabIndex|tabindex/i.test(attrs)) {
          return null;
        }
        return {
          message: "Clickable `<div>`/`<span>` without button semantics or keyboard support. Use `<button type=\"button\">`.",
        };
      });
    },
  },
  {
    id: "missing-form-label",
    name: "Form control missing accessible label",
    category: "a11y",
    severity: "error",
    immediate: true,
    description: "Inputs relying solely on `placeholder` lose their label as soon as the user types.",
    rationale: "Associate a `<label for>` or provide `aria-label` / `aria-labelledby` on every input control.",
    bad: "<input type=\"email\" placeholder=\"Email\" />",
    good: "<label htmlFor=\"email\">Email</label><input id=\"email\" type=\"email\" />",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<input\b([^>]*)>/gi, (m) => {
        const attrs = m[1];
        if (/\btype=["'](?:hidden|submit|button|reset|image)["']/i.test(attrs)) return null;
        if (/\b(?:aria-label|aria-labelledby|id)\s*=/i.test(attrs)) return null;
        return {
          message: "`<input>` has no `id` (for `<label>`), `aria-label`, or `aria-labelledby`.",
        };
      });
    },
  },
  {
    id: "zoom-disabled",
    name: "Pinch-to-zoom disabled in viewport meta",
    category: "a11y",
    severity: "error",
    immediate: true,
    fixable: true,
    description: "`user-scalable=no` or `maximum-scale=1` prevents low-vision users from zooming on mobile.",
    rationale: "WCAG 1.4.4 mandates that users can resize text up to 200% without loss of functionality.",
    bad: "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, user-scalable=no\">",
    good: "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /,\s*(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0)?)\b/gi,
        (m) => ({
          message: `Viewport disables pinch-to-zoom (\`${m[0].trim()}\`). Remove to satisfy WCAG 1.4.4.`,
          fix: {
            start: m.index,
            end: m.index + m[0].length,
            replacement: "",
          },
        })
      );
    },
  },
  {
    id: "missing-lang-attr",
    name: "HTML document missing lang attribute",
    category: "a11y",
    severity: "warning",
    immediate: true,
    fixable: true,
    description: "Screen readers need `<html lang=\"...\">` to load the correct pronunciation dictionary.",
    rationale: "WCAG 3.1.1 (Level A) requires the primary human language of the page to be programmatically determined.",
    bad: "<html>",
    good: "<html lang=\"en\">",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<html(?:\s+(?![^>]*\blang\s*=)[^>]*)?>/gi, (m) => ({
        message: "`<html>` element is missing a `lang` attribute (WCAG 3.1.1).",
        fix: {
          start: m.index,
          end: m.index + 5,
          replacement: '<html lang="en"',
        },
      }));
    },
  },
  {
    id: "positive-tabindex",
    name: "Positive tabindex disrupts focus order",
    category: "a11y",
    severity: "warning",
    immediate: true,
    fixable: true,
    description: "Any `tabindex > 0` hijacks natural DOM tab order and creates unpredictable keyboard jumps.",
    rationale: "Use DOM order with `tabindex=\"0\"` or `tabindex=\"-1\"` exclusively.",
    bad: "<button tabindex=\"5\">Submit</button>",
    good: "<button tabindex=\"0\">Submit</button>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /\b(tab[Ii]ndex)\s*=\s*(?:"([1-9]\d*)"|'([1-9]\d*)'|\{([1-9]\d*)\})/g, (m) => {
        const attr = m[1];
        const isJsx = m[4] != null;
        return {
          message: `Positive \`${attr}\` (${m[2] || m[3] || m[4]}) breaks natural keyboard tab order. Use \`0\`.`,
          fix: {
            start: m.index,
            end: m.index + m[0].length,
            replacement: isJsx ? `${attr}={0}` : `${attr}="0"`,
          },
        };
      });
    },
  },

  // ── Motion & Rendering Performance ─────────────────────────────────────────
  {
    id: "missing-reduced-motion",
    name: "Animations without prefers-reduced-motion",
    category: "motion",
    severity: "warning",
    immediate: false,
    description: "Stylesheets defining `@keyframes` or `animation:` should honor `@media (prefers-reduced-motion: reduce)`.",
    rationale: "Vestibular disorders can be triggered by unguarded motion. Provide a calm opacity/state alternative.",
    bad: "@keyframes slide { from { transform: translateY(20px); } to { transform: none; } }",
    good: "@media (prefers-reduced-motion: reduce) { .panel { animation: none; } }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      const kf = ctx.content.match(/@keyframes\s+[a-zA-Z0-9_-]+/);
      if (kf && !/prefers-reduced-motion/i.test(ctx.content)) {
        ctx.report({
          offset: kf.index,
          length: kf[0].length,
          message: "Stylesheet defines `@keyframes` without a `@media (prefers-reduced-motion: reduce)` safeguard.",
        });
      }
    },
  },
  {
    id: "transition-all",
    name: "Broad transition: all performance hazard",
    category: "motion",
    severity: "warning",
    immediate: true,
    fixable: true,
    description: "`transition: all` animates unintended layout properties and causes jank and layout thrash.",
    rationale: "Explicitly list only GPU-composited or targeted properties (`transform`, `opacity`, `color`, `background-color`).",
    bad: "transition: all 200ms ease;",
    good: "transition: transform 200ms ease, opacity 200ms ease;",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /transition\s*:\s*all\b/gi, (m) => ({
        message: "`transition: all` can trigger layout thrashing. Specify explicit properties (`transform, opacity`).",
        fix: {
          start: m.index,
          end: m.index + m[0].length,
          replacement: "transition: transform, opacity",
        },
      }));
      addRegexFindings(ctx, /(?:class(?:Name)?\s*=\s*["'`][^"'`]*?)(\btransition-all\b)/g, (m) => {
        const tokenOffset = m.index + m[0].lastIndexOf("transition-all");
        return {
          offset: tokenOffset,
          length: "transition-all".length,
          message: "Tailwind `transition-all` animates all properties. Prefer `transition-colors` or `transition-transform`.",
          fix: {
            start: tokenOffset,
            end: tokenOffset + "transition-all".length,
            replacement: "transition-colors",
          },
        };
      });
    },
  },
  {
    id: "will-change-overuse",
    name: "Broad will-change at rest",
    category: "motion",
    severity: "advisory",
    immediate: false,
    description: "Leaving `will-change: all` or applying `will-change` broadly consumes excessive GPU layer memory.",
    rationale: "Apply `will-change` only to specific elements during active complex animations.",
    bad: "* { will-change: transform; }",
    good: ".drawer.is-dragging { will-change: transform; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /will-change\s*:\s*all\b/gi, () => ({
        message: "`will-change: all` promotes excessive compositor layers. Target a single property only when animating.",
      }));
    },
  },
  {
    id: "viewport-vh-trap",
    name: "100vh mobile browser bar trap",
    category: "quality",
    severity: "warning",
    immediate: true,
    fixable: true,
    description: "`100vh` overflows behind mobile Safari/Chrome address bars; use `100dvh` instead.",
    rationale: "Dynamic viewport height (`100dvh`) adapts cleanly as mobile browser chrome expands and collapses.",
    bad: "min-height: 100vh;",
    good: "min-height: 100dvh;",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /((?:min-)?height\s*:\s*)100vh\b/gi, (m) => {
        const line = ctx.lineIndex.getLine(ctx.lineIndex.offsetToPos(m.index).line);
        if (line.includes("100dvh") || line.includes("100svh")) return null;
        return {
          message: "`100vh` clips under mobile browser chrome. Upgrade to `100dvh`.",
          fix: {
            start: m.index,
            end: m.index + m[0].length,
            replacement: `${m[1]}100dvh`,
          },
        };
      });
    },
  },
  {
    id: "z-index-war",
    name: "Arbitrary z-index escalation",
    category: "quality",
    severity: "advisory",
    immediate: false,
    description: "Magic `z-index` values like `9999` indicate unmanaged stacking contexts.",
    rationale: "Define a small semantic z-index scale (`--z-dropdown: 10`, `--z-modal: 40`, `--z-toast: 50`).",
    bad: "z-index: 99999;",
    good: "z-index: var(--z-modal);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:z-index\s*:\s*([1-9]\d{3,})|\bz-\[([1-9]\d{3,})\])/gi, (m) => ({
        message: `Arbitrary high z-index (${m[1] || m[2]}). Replace with a semantic stacking scale.`,
      }));
    },
  },

  // ── Design System Token Drift (DESIGN.md) ──────────────────────────────────
  {
    id: "design-system-color",
    name: "Color outside DESIGN.md palette",
    category: "tokens",
    severity: "advisory",
    immediate: false,
    description: "Hard-coded colors not declared in `DESIGN.md` create visual drift over time.",
    rationale: "Reference semantic CSS variables or documented palette tokens from `DESIGN.md`.",
    bad: "color: #3a7bd5;",
    good: "color: var(--accent-primary);",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      if (!ctx.designTokens || ctx.designTokens.colors.size === 0) return;
      addRegexFindings(ctx, /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (m) => {
        const parsed = parseColor(m[0]);
        if (!parsed) return null;
        const hex = toHex(parsed);
        if (hex === "#ffffff" || hex === "#000000") return null;
        if (!ctx.designTokens.colors.has(hex)) {
          return {
            message: `Color \`${m[0]}\` (${hex}) is not declared in DESIGN.md. Use a design token or document it.`,
          };
        }
        return null;
      });
    },
  },
  {
    id: "design-system-font",
    name: "Font outside DESIGN.md typography",
    category: "tokens",
    severity: "warning",
    immediate: false,
    description: "Using fonts not declared in `DESIGN.md` breaks brand typographic consistency.",
    rationale: "Stick to the documented display, body, and mono families in `DESIGN.md`.",
    bad: "font-family: 'Montserrat', sans-serif;",
    good: "font-family: var(--font-display);",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      if (!ctx.designTokens || ctx.designTokens.fonts.size === 0) return;
      addRegexFindings(ctx, /font-family\s*:\s*([^;}\n]+)/gi, (m) => {
        const first = m[1].split(",")[0].replace(/['"`]/g, "").trim().toLowerCase();
        if (!first || first.startsWith("var(")) return null;
        if (["sans-serif", "serif", "monospace", "system-ui", "inherit", "ui-sans-serif", "ui-monospace"].includes(first)) {
          return null;
        }
        if (!ctx.designTokens.fonts.has(first)) {
          return {
            message: `Font "${first}" is not listed in DESIGN.md (${[...ctx.designTokens.fonts].join(", ")}).`,
          };
        }
        return null;
      });
    },
  },
];
