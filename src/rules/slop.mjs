import { parseColor, isCreamPalette, isAiPurpleOrCyan } from "../color.mjs";

const MARKUP_EXTS = new Set([".html", ".htm", ".jsx", ".tsx", ".vue", ".svelte", ".astro", ".mdx"]);
const STYLE_EXTS = new Set([".css", ".scss", ".sass", ".less"]);
const ALL_UI_EXTS = new Set([...MARKUP_EXTS, ...STYLE_EXTS, ".js", ".mjs", ".ts"]);

function addRegexFindings(ctx, re, makeFinding) {
  re.lastIndex = 0;
  let m;
  let count = 0;
  while ((m = re.exec(ctx.content)) !== null) {
    if (++count > 200) break; // safety guard
    const res = makeFinding(m);
    if (res) ctx.report({ offset: m.index, length: m[0].length, ...res });
    if (m[0].length === 0) re.lastIndex++;
  }
}

const OVERUSED_FONTS = [
  "inter",
  "roboto",
  "fraunces",
  "geist",
  "plus jakarta sans",
  "space grotesk",
];

const BUZZWORDS_RE =
  /\b(supercharge|revolutionize|unleash|game[- ]chang(?:er|ing)|next[- ]gen(?:eration)?|elevate your|seamless(?:ly)?\s+(?:integrate|workflow|experience)|cutting[- ]edge|unlock the power|reimagine|ai[- ]powered\s+future|10x your)\b/gi;

const THEATER_SLOP_RE =
  /\b(built for the future|crafted with (?:precision|care|passion)|designed for modern teams|where [a-z]+ meets [a-z]+|redefining what'?s possible|the future of [a-z]+ is here)\b/gi;

export const SLOP_RULES = [
  {
    id: "overused-font",
    name: "Overused AI default font",
    category: "slop",
    severity: "warning",
    immediate: true,
    description:
      "Inter, Roboto, Fraunces, Geist, Plus Jakarta Sans, and Space Grotesk have become unmistakable defaults across AI-generated interfaces.",
    rationale:
      "Every wave of AI-generated UI converges on the same handful of fonts. Choosing an intentional typeface rooted in the product's world immediately separates craft from template.",
    bad: "font-family: 'Inter', sans-serif;",
    good: "font-family: 'Instrument Sans', 'Satoshi', system-ui, sans-serif;",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      const allowed = new Set((ctx.allowValues("overused-font") || []).map((v) => v.toLowerCase()));
      const re = /(?:font-family\s*:\s*[^;}\n]+|fonts\.googleapis\.com\/css2?\?[^"'\s)]+|font-(?:inter|roboto|geist))/gi;
      addRegexFindings(ctx, re, (m) => {
        const lower = m[0].toLowerCase();
        for (const font of OVERUSED_FONTS) {
          if (allowed.has(font)) continue;
          const escaped = font.replace(/\s+/g, "[\\s+_-]+");
          if (new RegExp(`(?:^|['"\\s,:=+-])${escaped}(?:$|['"\\s,&;:])`, "i").test(lower)) {
            return {
              message: `Overused default font "${font}" detected. Choose a distinctive typeface or allowlist it in .heav3ns.json.`,
              value: font,
            };
          }
        }
        return null;
      });
    },
  },
  {
    id: "gradient-text",
    name: "Gradient text",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Gradient-filled text via background-clip: text is decorative rather than meaningful.",
    rationale: "Gradient headings and metrics reduce legibility and are one of the strongest tells of generated landing pages. Use weight, scale, or solid color instead.",
    bad: ".hero h1 { background: linear-gradient(90deg, #6366f1, #ec4899); -webkit-background-clip: text; color: transparent; }",
    good: ".hero h1 { color: var(--ink-primary); font-weight: 700; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:-webkit-background-clip\s*:\s*text|bg-clip-text\b)/gi, () => ({
        message: "Gradient text detected (`background-clip: text` / `bg-clip-text`). Use solid ink with typographic hierarchy.",
      }));
    },
  },
  {
    id: "ai-color-palette",
    name: "AI purple/cyan cliché palette",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Purple-to-blue/pink gradients and neon cyan-on-dark palettes are the most recognizable AI UI tell.",
    rationale: "Defaulting to violet/indigo gradients or cyan glows signals generic AI tooling rather than a product-grounded palette.",
    bad: "background: linear-gradient(135deg, #7c3aed, #06b6d4);",
    good: "background: var(--surface-canvas);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      // Tailwind purple/violet/indigo + cyan/pink gradients
      addRegexFindings(
        ctx,
        /\bfrom-(?:purple|violet|indigo)-[4-7]00\b[^"'`]*\bto-(?:blue|cyan|pink|fuchsia|purple|violet)-[4-7]00\b/gi,
        () => ({
          message: "AI cliché purple/violet gradient detected. Ground your palette in the product's own world.",
        })
      );
      // CSS linear-gradient with purple + blue/cyan hexes
      addRegexFindings(ctx, /linear-gradient\([^)]+\)/gi, (m) => {
        const hexes = m[0].match(/#[0-9a-fA-F]{3,8}\b/g) || [];
        let hasPurple = false;
        let hasCyanOrBlue = false;
        for (const h of hexes) {
          const c = parseColor(h);
          if (!c) continue;
          const cls = isAiPurpleOrCyan(c);
          if (cls.isPurple) hasPurple = true;
          if (cls.isCyan) hasCyanOrBlue = true;
        }
        if (hasPurple && (hasCyanOrBlue || hexes.length >= 2)) {
          return {
            message: "Purple/cyan linear-gradient detected — high-signal AI palette cliché.",
          };
        }
        return null;
      });
    },
  },
  {
    id: "cream-palette",
    name: "Default warm cream/beige canvas",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Warm cream/beige page backgrounds (#faf7f2, #f5f0e6, beige) are the reflexive 'tasteful' AI default.",
    rationale: "Choose a surface tone intentionally derived from the brand and physical usage scene rather than defaulting to warm off-white.",
    bad: "body { background-color: #faf7f0; }",
    good: "body { background-color: var(--surface-ground); }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:body|:root|html)[^{]*\{[^}]*background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,8}|beige|ivory|linen|cornsilk|oldlace)/gi, (m) => {
        const c = parseColor(m[1]);
        if (c && isCreamPalette(c)) {
          return {
            message: `Warm cream/beige page canvas (${m[1]}) detected. Ensure this ground is genuinely required by the brief.`,
          };
        }
        return null;
      });
    },
  },
  {
    id: "side-tab",
    name: "Side-tab accent border",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "A thick accent bar down one side of a rounded box clashes with rounded corners.",
    rationale: "Use a full border, subtle background tint, or a leading icon/label instead of a one-sided stripe on a rounded container.",
    bad: "<div class=\"rounded-xl border-l-4 border-blue-500 p-4\">...</div>",
    good: "<div class=\"rounded-xl border border-slate-200 bg-slate-50 p-4\">...</div>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      // Tailwind rounded + border-l-4 / border-l-2
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\brounded(?:-(?:md|lg|xl|2xl|3xl))?\b[^"'`]*\bborder-[lr]-[248]\b[^"'`]*["'`]/gi,
        () => ({
          message: "Side-tab border (`border-l-*` / `border-r-*`) on a rounded container. Use a full border or subtle tint.",
        })
      );
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\bborder-[lr]-[248]\b[^"'`]*\brounded(?:-(?:md|lg|xl|2xl|3xl))?\b[^"'`]*["'`]/gi,
        () => ({
          message: "Side-tab border (`border-l-*` / `border-r-*`) on a rounded container. Use a full border or subtle tint.",
        })
      );
      // CSS block with border-left >= 3px and border-radius
      addRegexFindings(ctx, /\{[^{}]*border-(?:left|right)\s*:\s*[3-9]px[^{}]*border-radius\s*:\s*[1-9][^{}]*\}/gi, () => ({
        message: "One-sided accent border combined with `border-radius`. Replace with a full border or surface tint.",
      }));
    },
  },
  {
    id: "border-accent-on-rounded",
    name: "Thick accent border on rounded element",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "A thick top/bottom accent border on a rounded card clashes geometrically with its corners.",
    rationale: "Either remove the border-radius for a sharp architectural card or use a uniform 1px border.",
    bad: ".card { border-top: 4px solid #3b82f6; border-radius: 12px; }",
    good: ".card { border: 1px solid var(--border-subtle); border-radius: 12px; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /\{[^{}]*border-(?:top|bottom)\s*:\s*[3-9]px[^{}]*border-radius\s*:\s*[1-9][^{}]*\}/gi, () => ({
        message: "Thick single-edge border (`border-top`/`border-bottom`) on a rounded card clashes with corner geometry.",
      }));
    },
  },
  {
    id: "nested-cards",
    name: "Nested cards",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Cards nested inside cards create visual noise and excessive depth.",
    rationale: "Flatten the hierarchy with spacing, typography, and subtle dividers instead of boxes inside boxes.",
    bad: "<div class=\"card\"><div class=\"card\">Inner</div></div>",
    good: "<section class=\"card\"><div class=\"divide-y\">...</div></section>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<(?:div|section|article)[^>]*class(?:Name)?=["'][^"']*\bcard\b[^"']*["'][^>]*>(?:(?!(?:<\/(?:div|section|article)>)).){0,400}<(?:div|section|article)[^>]*class(?:Name)?=["'][^"']*\bcard\b[^"']*["']/gis,
        () => ({
          message: "Nested `.card` inside `.card` detected. Flatten hierarchy using spacing and typographic separation.",
        })
      );
    },
  },
  {
    id: "bounce-easing",
    name: "Bounce or elastic easing",
    category: "slop",
    severity: "advisory",
    immediate: false,
    fixable: true,
    description: "Bounce and elastic easing feel dated and gimmicky.",
    rationale: "Physical UI motion decelerates smoothly. Use exponential ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`).",
    bad: "transition: transform 300ms cubic-bezier(0.68, -0.55, 0.265, 1.55);",
    good: "transition: transform 240ms cubic-bezier(0.16, 1, 0.3, 1);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /cubic-bezier\(\s*[\d.]+\s*,\s*(?:-[\d.]+|1\.[2-9]\d*|[2-9]\.?\d*)\s*,\s*[\d.]+\s*,\s*(?:-[\d.]+|1\.[2-9]\d*|[2-9]\.?\d*)\s*\)/gi,
        (m) => ({
          message: `Overshoot/bounce easing \`${m[0]}\`. Prefer exponential ease-out \`cubic-bezier(0.16, 1, 0.3, 1)\`.`,
          fix: {
            start: m.index,
            end: m.index + m[0].length,
            replacement: "cubic-bezier(0.16, 1, 0.3, 1)",
          },
        })
      );
      addRegexFindings(ctx, /\banimate-bounce\b/g, (m) => ({
        message: "Tailwind `animate-bounce` utility creates gimmicky decorative motion.",
        fix: {
          start: m.index,
          end: m.index + m[0].length,
          replacement: "",
        },
      }));
    },
  },
  {
    id: "pulsing-dot",
    name: "Decorative pulsing status dot",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Small pulsing status dots simulate liveness decoratively.",
    rationale: "Reserve pulsing animation for genuine real-time telemetry; a crisp static dot with clear copy is calmer and more honest.",
    bad: "<span class=\"h-2 w-2 rounded-full bg-green-500 animate-ping\"></span>",
    good: "<span class=\"h-2 w-2 rounded-full bg-emerald-600\" aria-hidden=\"true\"></span>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\b(?:animate-ping|animate-pulse)\b[^"'`]*\brounded-full\b[^"'`]*["'`]/gi,
        () => ({
          message: "Decorative pulsing/pinging status dot detected. Reserve pulse animations for live streaming telemetry.",
        })
      );
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\brounded-full\b[^"'`]*\b(?:animate-ping|animate-pulse)\b[^"'`]*["'`]/gi,
        () => ({
          message: "Decorative pulsing/pinging status dot detected. Reserve pulse animations for live streaming telemetry.",
        })
      );
    },
  },
  {
    id: "blinking-cursor",
    name: "Decorative blinking cursor",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Fake blinking terminal cursors in heroes borrow dev-tool aesthetics as decoration.",
    rationale: "Real inputs draw their own caret; fake hero cursors distract from the headline.",
    bad: "<span class=\"blinking-cursor\">|</span>",
    good: "<!-- Let the headline carry attention without a fake caret -->",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /\b(?:blinking[-_]cursor|typewriter[-_]cursor|cursor[-_]blink)\b/gi, () => ({
        message: "Decorative blinking cursor class/animation detected outside a real input field.",
      }));
    },
  },
  {
    id: "dark-glow",
    name: "Glowing neon shadow accents",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Zero-offset colored box-shadow halos are decorative glow slop.",
    rationale: "Real elevation shadows carry a directional Y offset and neutral ink. Colored zero-offset halos look like generic AI dark themes.",
    bad: "box-shadow: 0 0 40px rgba(139, 92, 246, 0.6);",
    good: "box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /box-shadow\s*:\s*0(?:px)?\s+0(?:px)?\s+(?:[2-9]\d|\d{3,})px[^;\n]*(?:rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}|hsl)/gi,
        (m) => {
          const colorMatch = m[0].match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}|hsla?\([^)]+\)/i);
          if (colorMatch) {
            const c = parseColor(colorMatch[0]);
            if (c) {
              const cls = isAiPurpleOrCyan(c);
              if (cls.isPurple || cls.isCyan || (c.r !== c.g || c.g !== c.b)) {
                return {
                  message: "Zero-offset colored glow shadow (`box-shadow: 0 0 ...`). Use directional neutral elevation.",
                };
              }
            }
          }
          return null;
        }
      );
    },
  },
  {
    id: "radial-halo",
    name: "Radial-gradient background halo",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Blurred radial-gradient blobs behind hero sections are overused decorative noise.",
    rationale: "Let typography, composition, and real imagery establish focus instead of floating ambient blur orbs.",
    bad: "<div class=\"absolute blur-3xl bg-purple-500/30 rounded-full\"></div>",
    good: "<!-- Use structured layout and deliberate surface contrast -->",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\bblur-(?:2xl|3xl)\b[^"'`]*\b(?:rounded-full|pointer-events-none)\b[^"'`]*["'`]/gi,
        () => ({
          message: "Ambient blurred halo orb (`blur-2xl`/`blur-3xl`) detected. Remove decorative glow blobs.",
        })
      );
    },
  },
  {
    id: "radial-spotlight-glow",
    name: "Decorative radial spotlight glow",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Radial gradient spotlight overlays behind content add visual noise without structural meaning.",
    rationale: "Use clean surface hierarchy rather than synthetic spotlight gradients.",
    bad: "background: radial-gradient(circle at 50% 0%, rgba(124,58,237,0.35), transparent 70%);",
    good: "background: var(--surface-elevated);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /radial-gradient\([^)]*(?:rgba?\(\s*(?:1[0-6]\d|9\d)\s*,\s*(?:[0-9]\d)\s*,\s*(?:2[0-5]\d|1[89]\d)|#(?:7c3aed|8b5cf6|6366f1|06b6d4|22d3ee))[^)]*transparent/gi,
        () => ({
          message: "Decorative purple/cyan radial spotlight gradient detected.",
        })
      );
    },
  },
  {
    id: "marquee",
    name: "Auto-scrolling marquee",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Auto-scrolling logo or testimonial marquees add distracting motion and fail WCAG Pause/Stop/Hide.",
    rationale: "Display social proof or items in a calm, scannable grid or static strip.",
    bad: "<div class=\"animate-marquee flex gap-8\">...</div>",
    good: "<ul class=\"grid grid-cols-2 md:grid-cols-5 gap-6\">...</ul>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /(?:<marquee\b|\b(?:animate-marquee|marquee-track|infinite-marquee)\b)/gi, () => ({
        message: "Auto-scrolling marquee detected. Prefer a static, scannable layout that respects user control.",
      }));
    },
  },
  {
    id: "hero-eyebrow-chip",
    name: "Hero eyebrow / pill chip",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "A rounded pill badge floating above every hero headline is an AI landing-page reflex.",
    rationale: "Delete the eyebrow pill and let the headline open the page directly.",
    bad: "<span class=\"rounded-full px-3 py-1 text-xs uppercase\">✨ Introducing v2.0</span><h1>...</h1>",
    good: "<h1>...</h1>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<(?:span|div|p)[^>]*class(?:Name)?=["'][^"']*\b(?:eyebrow|hero-badge|hero-pill)\b[^"']*["'][^>]*>/gi,
        () => ({
          message: "Hero eyebrow/pill badge detected above heading. Delete the kicker and lead with the headline.",
        })
      );
    },
  },
  {
    id: "kicker-above-heading",
    name: "Kicker / eyebrow label above heading",
    category: "slop",
    severity: "warning",
    immediate: true,
    description: "Uppercase tracked kicker labels above every section heading add repetitive clutter.",
    rationale: "Banned in the Craft Floor: let the heading carry the section on its own.",
    bad: "<p class=\"text-xs uppercase tracking-widest\">FEATURES</p><h2>Built for speed</h2>",
    good: "<h2>Built for speed</h2>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<(?:p|span|div)[^>]*class(?:Name)?=["'][^"']*\buppercase\b[^"']*\btracking-(?:wider|widest)\b[^"']*["'][^>]*>[^<]{2,40}<\/(?:p|span|div)>\s*<h[1-3]\b/gi,
        () => ({
          message: "Uppercase tracked kicker label directly above a heading. Remove the eyebrow and let the heading lead.",
        })
      );
    },
  },
  {
    id: "numbered-section-labels",
    name: "Decorative numbered section markers",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Tiny 01 / 02 / 03 labels above sections when sequence carries no actual meaning.",
    rationale: "Only number steps when order is genuinely sequential (e.g., onboarding steps).",
    bad: "<span class=\"section-number\">01</span><h2>Features</h2>",
    good: "<h2>Features</h2>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<(?:span|div|p)[^>]*>\s*0[1-9]\s*(?:\/|—|–|\.)?\s*<\/(?:span|div|p)>\s*<h[2-4]\b/gi, () => ({
        message: "Decorative `01`/`02` section marker above heading. Remove unless sequence is semantically required.",
      }));
    },
  },
  {
    id: "icon-tile-stack",
    name: "Icon tile stacked above heading",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "A rounded-square tinted icon tile stacked above every feature card heading is a default SaaS cliché.",
    rationale: "Vary rhythm with real product screenshots, diagrams, or clean typographic hierarchy.",
    bad: "<div class=\"h-12 w-12 rounded-xl bg-indigo-100 flex items-center justify-center\"><Icon /></div><h3>Fast</h3>",
    good: "<h3>Fast</h3><p>...</p>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<div[^>]*class(?:Name)?=["'][^"']*\b(?:w-1[02]|h-1[02]|size-1[02])\b[^"']*\brounded-(?:lg|xl|2xl)\b[^"']*["'][^>]*>\s*<(?:svg|[A-Z]\w+Icon)\b[^]*?<\/div>\s*<h[34]\b/gi,
        () => ({
          message: "Rounded-square icon tile stacked above card heading. Vary visual structure beyond identical icon-tile grids.",
        })
      );
    },
  },
  {
    id: "italic-serif-display",
    name: "Italic serif accent inside display headline",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "A single italicized serif word inside a sans headline has become an overused AI editorial cliché.",
    rationale: "Use authentic typographic contrast, scale, or imagery rather than the formulaic one-italic-word hero.",
    bad: "<h1>Build something <em class=\"font-serif italic\">extraordinary</em></h1>",
    good: "<h1>Build something extraordinary</h1>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /<h1\b[^>]*>[^<]*<(?:em|i|span)[^>]*class(?:Name)?=["'][^"']*\bfont-serif\b[^"']*\bitalic\b[^"']*["'][^>]*>/gi,
        () => ({
          message: "Formulaic italic-serif accent word inside `<h1>` display headline.",
        })
      );
    },
  },
  {
    id: "oversized-h1",
    name: "Oversized hero headline",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Display headlines above 6rem (96px) often break wrapping and push primary content below the fold.",
    rationale: "Craft Floor caps display headlines at 6rem unless an editorial poster explicitly earns larger scale.",
    bad: "h1 { font-size: 8rem; }",
    good: "h1 { font-size: clamp(2.5rem, 5vw, 4.5rem); }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /font-size\s*:\s*(?:([7-9](?:\.\d+)?|\d{2,}(?:\.\d+)?)rem|(1[0-9]\d|[2-9]\d{2})px)/gi, (m) => ({
        message: `Oversized font-size (\`${m[0]}\` > 6rem / 96px). Verify wrapping and above-the-fold framing.`,
      }));
    },
  },
  {
    id: "extreme-negative-tracking",
    name: "Crushed letter spacing",
    category: "slop",
    severity: "warning",
    immediate: true,
    fixable: true,
    description: "Letter spacing tighter than -0.04em causes characters to collide and degrades legibility.",
    rationale: "Craft Floor sets a tracking floor of -0.04em (-0.02em to -0.03em usually reads best).",
    bad: "h1 { letter-spacing: -0.08em; }",
    good: "h1 { letter-spacing: -0.03em; }",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /letter-spacing\s*:\s*(-0\.0[5-9]\d*|-0\.[1-9]\d*|-[1-9]\d*(?:\.\d+)?)em/gi, (m) => ({
        message: `Crushed letter-spacing (\`${m[0]}\`). Craft floor minimum is -0.04em.`,
        fix: {
          start: m.index,
          end: m.index + m[0].length,
          replacement: "letter-spacing: -0.03em",
        },
      }));
    },
  },
  {
    id: "gpt-thin-border-wide-shadow",
    name: "Hairline border combined with wide soft shadow",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Declaring elevation twice (1px border + wide soft shadow) muddies surface hierarchy.",
    rationale: "Declare elevation once: either a crisp border OR a directional shadow, not both.",
    bad: "<div class=\"border border-gray-200 shadow-2xl\">...</div>",
    good: "<div class=\"border border-slate-200\">...</div>",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /class(?:Name)?=["'`][^"'`]*\bborder\b[^"'`]*\bshadow-(?:xl|2xl)\b[^"'`]*["'`]/gi,
        () => ({
          message: "Double elevation (`border` + `shadow-xl`/`shadow-2xl`). Commit to either border or shadow.",
        })
      );
    },
  },
  {
    id: "repeating-stripes-gradient",
    name: "Decorative repeating-gradient stripes",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Diagonal repeating-linear-gradient stripe fills are decorative texture clutter.",
    rationale: "Only use striped surfaces when representing an actual warning, blueprint, or canvas.",
    bad: "background: repeating-linear-gradient(45deg, #f3f4f6, #f3f4f6 10px, #fff 10px, #fff 20px);",
    good: "background: var(--surface-subtle);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /repeating-linear-gradient\s*\(/gi, () => ({
        message: "Decorative `repeating-linear-gradient` stripe pattern detected.",
      }));
    },
  },
  {
    id: "codex-grid-background",
    name: "Decorative grid-line background",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Synthetic two-axis CSS grid backgrounds belong only under real canvases, maps, or measuring tools.",
    rationale: "Remove decorative graph-paper backdrops from marketing pages and standard app views.",
    bad: "background-image: linear-gradient(to right, #eee 1px, transparent 1px), linear-gradient(to bottom, #eee 1px, transparent 1px);",
    good: "background-color: var(--surface-canvas);",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      addRegexFindings(
        ctx,
        /linear-gradient\([^)]*1px,\s*transparent\s+1px\)\s*,\s*linear-gradient\([^)]*1px,\s*transparent\s+1px\)/gi,
        () => ({
          message: "Decorative two-axis CSS grid-line background detected.",
        })
      );
    },
  },
  {
    id: "shape-assembled-illustration",
    name: "Shape-assembled inline SVG illustration",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Large inline SVGs built from piles of primitive shapes read as placeholder clip art.",
    rationale: "Icons and diagrams are fine; hero-sized illustrations deserve genuine artwork or photography.",
    bad: "<svg viewBox=\"0 0 800 600\"><circle .../><rect .../>... (15+ primitives)</svg>",
    good: "<img src=\"/artwork/hero.webp\" alt=\"...\" width=\"800\" height=\"600\" />",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /<svg\b[^>]*>[\s\S]{0,6000}?<\/svg>/gi, (m) => {
        const vb = m[0].match(/viewBox=["']\s*0\s+0\s+(\d+)\s+(\d+)/i);
        if (!vb) return null;
        const w = parseInt(vb[1], 10);
        const h = parseInt(vb[2], 10);
        if (w < 240 && h < 240) return null;
        const primitives = (m[0].match(/<(?:circle|rect|ellipse|polygon|line|path)\b/gi) || []).length;
        if (primitives >= 14) {
          return {
            message: `Large inline SVG (${w}×${h}) assembled from ${primitives} primitives. Verify it is an intentional diagram, not placeholder clip art.`,
          };
        }
        return null;
      });
    },
  },
  {
    id: "marketing-buzzword",
    name: "Generic AI marketing buzzword",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Cliché marketing phrases ('supercharge', 'revolutionize', 'unleash', 'seamless') signal generic AI copy.",
    rationale: "Replace hype with concrete, verifiable product capabilities written in plain language.",
    bad: "<p>Supercharge your workflow with our revolutionary AI-powered platform.</p>",
    good: "<p>Ship UI reviews in 40ms with zero runtime dependencies.</p>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, BUZZWORDS_RE, (m) => ({
        message: `Generic marketing buzzword "${m[0]}". Replace with concrete, specific product language.`,
      }));
    },
  },
  {
    id: "theater-slop-phrase",
    name: "Theater framing copy",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Grandiose empty slogans ('crafted with precision', 'built for the future') add zero information.",
    rationale: "State what the product actually does for the user.",
    bad: "<p>Crafted with precision. Built for the future.</p>",
    good: "<p>Deterministic design linting for HTML, CSS, and JSX.</p>",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, THEATER_SLOP_RE, (m) => ({
        message: `Empty theater copy "${m[0]}". Replace with factual product truth.`,
      }));
    },
  },
  {
    id: "em-dash-overuse",
    name: "Em-dash overuse in UI copy",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Heavy em-dash cadence (4+ em-dashes in one UI file) is a strong LLM copy tell.",
    rationale: "Prefer crisp sentences, periods, or colons for scannable interface copy.",
    bad: "Fast — reliable — effortless — built for teams — everywhere.",
    good: "Fast, reliable, and built for product teams.",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      const matches = [...ctx.content.matchAll(/—/g)];
      if (matches.length >= 6) {
        ctx.report({
          offset: matches[0].index,
          length: 1,
          message: `Em-dash overuse (${matches.length} occurrences in file). Tighten UI copy with periods and direct phrasing.`,
        });
      }
    },
  },
  {
    id: "aphoristic-cadence",
    name: "Aphoristic 'Not X. Y.' AI cadence",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Repeated 'Not just X. It's Y.' contrast slogans are a hallmark of LLM-generated marketing copy.",
    rationale: "Say what the product IS directly instead of theatrical negation.",
    bad: "Not just a linter. A design partner.",
    good: "A deterministic design linter and playbook.",
    appliesTo: MARKUP_EXTS,
    run(ctx) {
      addRegexFindings(ctx, /\bNot\s+(?:just|merely|only)\s+[^.<>\n]{3,35}\.\s+(?:It'?s|We'?re|A\s)\b/g, (m) => ({
        message: `Aphoristic AI copy cadence ("${m[0].trim()}"). State what the product does directly.`,
      }));
    },
  },
  {
    id: "monotonous-spacing",
    name: "Monotonous uniform spacing",
    category: "slop",
    severity: "advisory",
    immediate: false,
    description: "Using the exact same padding/gap value everywhere flattens visual grouping and rhythm.",
    rationale: "Group related elements tightly and separate distinct sections generously.",
    bad: "Repeating `p-6 gap-6` on every nested container without variation.",
    good: "Tight `gap-2` inside groups, `gap-8` or `py-16` between sections.",
    appliesTo: ALL_UI_EXTS,
    run(ctx) {
      const gaps = [...ctx.content.matchAll(/\b(?:gap|p|m)-(\d+)\b/g)].map((m) => ({ val: m[1], idx: m.index }));
      if (gaps.length >= 10) {
        const counts = new Map();
        for (const g of gaps) counts.set(g.val, (counts.get(g.val) || 0) + 1);
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        if (top && top[1] / gaps.length >= 0.85 && counts.size <= 2) {
          ctx.report({
            offset: gaps[0].idx,
            length: 4,
            message: `Monotonous spacing: ${top[1]}/${gaps.length} utilities reuse scale step \`${top[0]}\`. Vary rhythm between tight groups and generous sections.`,
          });
        }
      }
    },
  },
  {
    id: "flat-type-hierarchy",
    name: "Flat type hierarchy",
    category: "slop",
    severity: "warning",
    immediate: false,
    description: "Headings and body text separated by less than 1.25× leave the page hierarchy flat.",
    rationale: "Establish clear typographic scale steps so visitors can scan the page in seconds.",
    bad: "body { font-size: 16px; } h1 { font-size: 18px; }",
    good: "body { font-size: 16px; } h1 { font-size: 2.5rem; }",
    appliesTo: STYLE_EXTS,
    run(ctx) {
      const bodyMatch = ctx.content.match(/body\s*\{[^}]*font-size\s*:\s*([\d.]+)(px|rem)/i);
      const h1Match = ctx.content.match(/h1\s*\{[^}]*font-size\s*:\s*([\d.]+)(px|rem)/i);
      if (bodyMatch && h1Match) {
        const toPx = (v, u) => (u === "rem" ? parseFloat(v) * 16 : parseFloat(v));
        const bPx = toPx(bodyMatch[1], bodyMatch[2]);
        const hPx = toPx(h1Match[1], h1Match[2]);
        if (bPx > 0 && hPx / bPx < 1.25) {
          ctx.report({
            offset: h1Match.index,
            length: h1Match[0].length,
            message: `Flat type hierarchy: \`h1\` (${hPx}px) is only ${(hPx / bPx).toFixed(2)}× body (${bPx}px). Use at least 1.5×–2.5× contrast.`,
          });
        }
      }
    },
  },
];
