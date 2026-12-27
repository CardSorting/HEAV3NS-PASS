import {
  parseColor,
  parseTailwindToken,
  contrastRatio,
  isGrayish,
  isChromaticSurface,
} from "../color.mjs";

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

export const QUALITY_RULES = [
  {
    id: "low-contrast",
    name: "Low WCAG text contrast",
    category: "quality",
    severity: "error",
    immediate: true,
    description: "Text and background color pairs must meet WCAG 2.1 AA contrast (≥ 4.5:1 normal, ≥ 3:1 large).",
    rationale: "Low contrast excludes users with low vision and degrades readability in bright environments.",
    bad: "<div class=\"bg-slate-100 text-slate-400\">Details</div>",
    good: "<div class=\"bg-slate-100 text-slate-700\">Details</div>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      // 1. Check CSS rule blocks declaring both color and background-color
      const blockRe = /\{([^{}]+)\}/g;
      let m;
      while ((m = blockRe.exec(ctx.content)) !== null) {
        const body = m[1];
        const fgM = body.match(/(?:^|;|\s)color\s*:\s*([^;}\n]+)/i);
        const bgM = body.match(/background(?:-color)?\s*:\s*([^;}\n]+)/i);
        if (!fgM || !bgM) continue;
        const fg = parseColor(fgM[1].trim().split(/\s+/)[0]);
        const bg = parseColor(bgM[1].trim().split(/\s+/)[0]);
        if (!fg || !bg || bg.a < 0.8) continue;
        const ratio = contrastRatio(fg, bg);
        if (ratio < 4.5) {
          ctx.report({
            offset: m.index + body.indexOf(fgM[0]),
            length: fgM[0].length,
            message: `Low WCAG contrast (${ratio.toFixed(2)}:1 < 4.5:1) between \`${fgM[1].trim()}\` and \`${bgM[1].trim()}\`.`,
          });
        }
      }

      // 2. Check Tailwind class pairs (bg-<color> + text-<color>) on the same element
      const classRe = /class(?:Name)?=["'`]([^"'`]+)["'`]/g;
      while ((m = classRe.exec(ctx.content)) !== null) {
        const classes = m[1].split(/\s+/);
        let bgToken = null;
        let textToken = null;
        let isLarge = false;
        for (const cls of classes) {
          if (cls.startsWith("bg-") && !cls.includes(":")) {
            const parsed = parseTailwindToken(cls.slice(3));
            if (parsed) bgToken = { cls, color: parsed };
          } else if (cls.startsWith("text-") && !cls.includes(":")) {
            const parsed = parseTailwindToken(cls.slice(5));
            if (parsed) textToken = { cls, color: parsed };
          } else if (/^text-(?:2xl|3xl|4xl|5xl|6xl|7xl)$/.test(cls)) {
            isLarge = true;
          }
        }
        if (bgToken && textToken && bgToken.color.a >= 0.8) {
          const ratio = contrastRatio(textToken.color, bgToken.color);
          const min = isLarge ? 3.0 : 4.5;
          if (ratio < min) {
            ctx.report({
              offset: m.index,
              length: m[0].length,
              message: `Low WCAG contrast (${ratio.toFixed(2)}:1 < ${min}:1) for \`${textToken.cls}\` on \`${bgToken.cls}\`.`,
            });
          }
        }
      }
    },
  },
  {
    id: "gray-on-color",
    name: "Neutral gray text on colored surface",
    category: "quality",
    severity: "warning",
    immediate: true,
    description: "Achromatic gray text on a saturated colored background looks muddy and lifeless.",
    rationale: "Tint secondary text from the surface hue or foreground ink instead of dropping neutral gray onto color.",
    bad: "<div class=\"bg-blue-600 text-gray-300\">Muted</div>",
    good: "<div class=\"bg-blue-600 text-blue-100\">Muted</div>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      const classRe = /class(?:Name)?=["'`]([^"'`]+)["'`]/g;
      let m;
      while ((m = classRe.exec(ctx.content)) !== null) {
        const classes = m[1].split(/\s+/);
        let bg = null;
        let fg = null;
        for (const cls of classes) {
          if (cls.startsWith("bg-") && !cls.includes(":")) {
            const c = parseTailwindToken(cls.slice(3));
            if (c) bg = { cls, color: c };
          } else if (cls.startsWith("text-") && !cls.includes(":")) {
            const c = parseTailwindToken(cls.slice(5));
            if (c) fg = { cls, color: c };
          }
        }
        if (bg && fg && isChromaticSurface(bg.color) && isGrayish(fg.color)) {
          ctx.report({
            offset: m.index,
            length: m[0].length,
            message: `Neutral gray \`${fg.cls}\` on colored surface \`${bg.cls}\`. Tint text from the surface hue instead.`,
          });
        }
      }
    },
  },
  {
    id: "tiny-text",
    name: "Tiny body text (< 12px)",
    category: "quality",
    severity: "warning",
    immediate: true,
    description: "Text smaller than 12px (0.75rem) strains eyes and fails readability on mobile.",
    rationale: "Keep body copy at 16px+ and functional UI labels at least 12px (0.75rem).",
    bad: "font-size: 10px;",
    good: "font-size: 0.875rem;",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /font-size\s*:\s*([0-9]|1[01])px\b/gi, (m) => ({
        message: `Tiny text (\`${m[0]}\`). Keep readable UI text at ≥ 12px (body ≥ 16px).`,
      }));
      addRegexFindings(ctx, /\btext-\[(?:[6-9]|1[01])px\]/g, (m) => ({
        message: `Tiny arbitrary Tailwind font size (\`${m[0]}\`). Use \`text-xs\` (12px) or larger.`,
      }));
    },
  },
  {
    id: "tight-leading",
    name: "Tight line-height on body copy",
    category: "quality",
    severity: "warning",
    immediate: false,
    description: "Line-height below 1.25 on paragraph or body text causes lines to crowd together.",
    rationale: "Body copy reads comfortably at 1.45–1.65 line-height.",
    bad: "p { line-height: 1.05; }",
    good: "p { line-height: 1.55; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:^|\s)(?:body|p)\s*\{[^}]*line-height\s*:\s*(0?\.\d+|1\.[01]\d*|1)\s*[;}]/gim, (m) => ({
        message: `Tight line-height (\`${m[1]}\`) on body/paragraph text. Aim for 1.45–1.65.`,
      }));
    },
  },
  {
    id: "line-length",
    name: "Excessive prose line length",
    category: "quality",
    severity: "warning",
    immediate: false,
    description: "Prose containers wider than 85ch force excessive horizontal eye travel.",
    rationale: "Keep readable body measure between 60ch and 75ch.",
    bad: ".article { max-width: 120ch; }",
    good: ".article { max-width: 68ch; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /max-width\s*:\s*(?:9\d|1\d{2,})ch\b/gi, (m) => ({
        message: `Excessive line measure (\`${m[0]}\`). Optimal reading width is 60ch–75ch.`,
      }));
    },
  },
  {
    id: "justified-text",
    name: "Justified body text",
    category: "quality",
    severity: "warning",
    immediate: false,
    description: "Full justification (`text-align: justify`) creates uneven 'rivers' of whitespace on the web.",
    rationale: "Left-aligned (or `text-align: start`) copy is easier to scan and more accessible for dyslexic readers.",
    bad: "p { text-align: justify; }",
    good: "p { text-align: start; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:text-align\s*:\s*justify|\btext-justify\b)/gi, (m) => ({
        message: `Justified text (\`${m[0]}\`) creates uneven word spacing rivers. Use \`text-align: start\`.`,
      }));
    },
  },
  {
    id: "all-caps-body",
    name: "All-caps body paragraph",
    category: "quality",
    severity: "warning",
    immediate: false,
    description: "Setting paragraph body copy in `text-transform: uppercase` slows reading speed.",
    rationale: "Reserve uppercase for short micro-labels or badges, never multi-word prose.",
    bad: "p { text-transform: uppercase; }",
    good: "p { text-transform: none; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:^|\s)(?:body|p)\s*\{[^}]*text-transform\s*:\s*uppercase/gim, () => ({
        message: "Body/paragraph styled with `text-transform: uppercase`. Reserve uppercase for short labels.",
      }));
    },
  },
  {
    id: "wide-tracking",
    name: "Excessively wide letter-spacing on body text",
    category: "quality",
    severity: "warning",
    immediate: false,
    description: "Wide tracking (> 0.12em) on normal prose breaks word shape recognition.",
    rationale: "Reserve wide tracking strictly for tiny uppercase labels.",
    bad: "p { letter-spacing: 0.2em; }",
    good: "p { letter-spacing: normal; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:^|\s)(?:body|p)\s*\{[^}]*letter-spacing\s*:\s*0\.[2-9]\d*em/gim, () => ({
        message: "Excessively wide letter-spacing on body/paragraph text.",
      }));
    },
  },
  {
    id: "skipped-heading",
    name: "Skipped heading level",
    category: "quality",
    severity: "warning",
    immediate: true,
    description: "Jumping heading levels (e.g. `<h1>` straight to `<h3>`) breaks screen-reader document outlines.",
    rationale: "Maintain sequential heading levels (`h1` → `h2` → `h3`) and control visual size with classes.",
    bad: "<h1>Dashboard</h1><h3>Metrics</h3>",
    good: "<h1>Dashboard</h1><h2 class=\"text-lg\">Metrics</h2>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      const headings = [...ctx.content.matchAll(/<h([1-6])\b/gi)];
      let prev = 0;
      for (const h of headings) {
        const lvl = parseInt(h[1], 10);
        if (prev > 0 && lvl > prev + 1) {
          ctx.report({
            offset: h.index,
            length: h[0].length,
            message: `Skipped heading level: \`<h${lvl}>\` follows \`<h${prev}>\`. Use \`<h${prev + 1}>\` and style size via CSS.`,
          });
        }
        prev = lvl;
      }
    },
  },
  {
    id: "broken-image",
    name: "Placeholder or broken image source",
    category: "quality",
    severity: "error",
    immediate: true,
    description: "Empty `src`, placeholder URLs (`via.placeholder.com`, `placehold.it`), or `#` image sources ship broken UI.",
    rationale: "Ship real, dimension-annotated imagery or remove the image element.",
    bad: "<img src=\"https://via.placeholder.com/600x400\" alt=\"hero\" />",
    good: "<img src=\"/images/hero.webp\" alt=\"Product workspace\" width=\"600\" height=\"400\" />",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<img\b[^>]*\bsrc=["'](\s*|#|https?:\/\/(?:via\.placeholder\.com|placehold\.it|placehold\.co|placekitten\.com|dummyimage\.com)[^"']*)["']/gi,
        (m) => ({
          message: `Broken or placeholder image source (\`${m[1] || "(empty)"}\`). Ship a real asset.`,
        })
      );
    },
  },
  {
    id: "hard-offset-shadow",
    name: "Hard offset neobrutalist shadow",
    category: "quality",
    severity: "advisory",
    immediate: false,
    description: "Zero-blur hard offset shadows (`4px 4px 0`) look out of place outside a committed neobrutalist system.",
    rationale: "Use soft directional elevation unless the brand explicitly specifies brutalist ink shadows.",
    bad: "box-shadow: 4px 4px 0 #000;",
    good: "box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /box-shadow\s*:\s*[2-9]px\s+[2-9]px\s+0(?:px)?(?:\s+0(?:px)?)?\s+[^;\n]+/gi, (m) => ({
        message: `Hard zero-blur offset shadow (\`${m[0]}\`). Verify neobrutalist aesthetic is intentional.`,
      }));
    },
  },
  {
    id: "hover-layout-shift",
    name: "Layout-shifting hover state",
    category: "quality",
    severity: "warning",
    immediate: true,
    description: "Changing `border-width`, `padding`, `margin`, `width`, or `height` on `:hover` causes jarring layout shifts.",
    rationale: "Animate `transform`, `opacity`, `box-shadow`, or `border-color` instead of box geometry on hover.",
    bad: ".btn:hover { border-width: 2px; padding: 14px; }",
    good: ".btn:hover { transform: translateY(-1px); }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /:hover\s*\{[^}]*\b(?:padding|margin|border-width|width|height|font-weight)\s*:/gi,
        () => ({
          message: "Geometry-mutating property inside `:hover` rule can cause layout shift. Use `transform` or `box-shadow`.",
        })
      );
    },
  },
  {
    id: "cramped-padding",
    name: "Cramped card or button padding",
    category: "quality",
    severity: "advisory",
    immediate: false,
    description: "Interactive cards or panels with tiny padding (< 8px) feel suffocated.",
    rationale: "Give containers comfortable internal breathing room (typically 16px–24px for cards).",
    bad: "<div class=\"card p-1\">...</div>",
    good: "<div class=\"card p-5\">...</div>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /class(?:Name)?=["'][^"']*\bcard\b[^"']*\bp-[01]\b[^"']*["']/gi, () => ({
        message: "Cramped padding (`p-0` or `p-1`) on a `.card` container. Give card content breathing room.",
      }));
    },
  },
  {
    id: "organic-clip-path",
    name: "Geometric clip-path masking organic photo",
    category: "quality",
    severity: "advisory",
    immediate: false,
    description: "Complex polygon clip-paths approximating organic contours look jagged.",
    rationale: "Use a real alpha-matted PNG/WebP cutout instead of hand-coded polygon masks.",
    bad: "clip-path: polygon(10% 0%, 90% 5%, 100% 50%, 85% 95%, 15% 100%, 0% 55%);",
    good: "/* Use a clean alpha-matted asset */",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /clip-path\s*:\s*polygon\((?:[^)]*,){5,}[^)]+\)/gi, () => ({
        message: "High-vertex `clip-path: polygon(...)` detected. Prefer a proper alpha-matted cutout asset.",
      }));
    },
  },
  {
    id: "content-hidden-at-rest",
    name: "Primary content hidden at rest",
    category: "quality",
    severity: "error",
    immediate: true,
    description: "Setting `opacity: 0` on sections or headings by default leaves the page blank if JS/scroll animations fail.",
    rationale: "Design from a visible resting default; enhance entrance progressively rather than hiding content at rest.",
    bad: ".hero-section { opacity: 0; }",
    good: ".hero-section { opacity: 1; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /(?:^|\s)(?:main|section|article|h1|\.hero[a-z0-9_-]*)\s*\{[^}]*opacity\s*:\s*0\s*[;}]/gim,
        () => ({
          message: "Primary surface or heading set to `opacity: 0` at rest. Keep content visible by default.",
        })
      );
    },
  },
];
