import fs from "node:fs";
import path from "node:path";
import { parseColor, toHex } from "./color.mjs";

export const DEFAULT_IGNORES = [
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  "target",
  "vendor",
  "coverage",
  ".cache",
  ".turbo",
  ".vercel",
  ".output",
  ".impeccable",
  ".heav3ns",
];

export const DEFAULT_CONFIG = {
  rules: {},
  allowValues: {},
  ignore: [...DEFAULT_IGNORES],
  minScore: null,
  designDoc: null,
  maxFileBytes: 2 * 1024 * 1024,
};

/**
 * Load `.heav3ns.json` (or `.impeccable/config.json` fallback) walking up from cwd.
 */
export function loadConfig(startDir) {
  const candidates = [
    path.join(startDir, ".heav3ns.json"),
    path.join(startDir, "heav3ns.config.json"),
    path.join(startDir, ".impeccable", "config.json"),
  ];

  let configPath = null;
  let raw = {};
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      configPath = candidate;
      try {
        raw = JSON.parse(fs.readFileSync(candidate, "utf8"));
      } catch (err) {
        throw new Error(`Invalid JSON in ${candidate}: ${err.message}`);
      }
      break;
    }
  }

  const merged = {
    ...DEFAULT_CONFIG,
    ...raw,
    rules: { ...DEFAULT_CONFIG.rules, ...(raw.rules || {}) },
    allowValues: { ...DEFAULT_CONFIG.allowValues, ...(raw.allowValues || {}) },
    ignore: Array.from(new Set([...DEFAULT_IGNORES, ...(Array.isArray(raw.ignore) ? raw.ignore : [])])),
    configPath,
  };

  return merged;
}

/**
 * Parse DESIGN.md (if present) to extract declared fonts, colors, radii, and font sizes
 * for deterministic design-system drift detection.
 */
export function loadDesignTokens(startDir, explicitPath = null) {
  const docPath = explicitPath
    ? path.resolve(startDir, explicitPath)
    : [path.join(startDir, "DESIGN.md"), path.join(startDir, "docs", "DESIGN.md")].find((p) =>
        fs.existsSync(p)
      );

  if (!docPath || !fs.existsSync(docPath)) return null;

  const text = fs.readFileSync(docPath, "utf8");
  const colors = new Set();
  const fonts = new Set();
  const radii = new Set();
  const fontSizes = new Set();

  // Extract hex colors
  for (const m of text.matchAll(/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g)) {
    const parsed = parseColor(m[0]);
    if (parsed) colors.add(toHex(parsed));
  }

  // Extract oklch/rgb/hsl colors
  for (const m of text.matchAll(/\b(?:oklch|rgb|rgba|hsl|hsla)\([^)]+\)/gi)) {
    const parsed = parseColor(m[0]);
    if (parsed) colors.add(toHex(parsed));
  }

  // Extract font names from font-family declarations or backticked font lines
  for (const m of text.matchAll(/font-family\s*:\s*([^;\n]+)/gi)) {
    for (const part of m[1].split(",")) {
      const cleaned = part.replace(/['"`]/g, "").trim().toLowerCase();
      if (cleaned && !["sans-serif", "serif", "monospace", "system-ui", "inherit"].includes(cleaned)) {
        fonts.add(cleaned);
      }
    }
  }
  for (const m of text.matchAll(/(?:display|body|mono|heading|primary|secondary)\s*(?:font|typeface)\s*[:\-–]\s*`?([A-Za-z][A-Za-z0-9\s-]{1,40})`?/gi)) {
    fonts.add(m[1].trim().toLowerCase());
  }

  // Extract border-radius values
  for (const m of text.matchAll(/(?:radius|rounded)[^:\n]*:\s*([0-9.]+(?:px|rem|em))/gi)) {
    radii.add(m[1].toLowerCase());
  }

  // Extract font-size values
  for (const m of text.matchAll(/(?:font-size|scale|body|h[1-6])[^:\n]*:\s*([0-9.]+(?:px|rem))/gi)) {
    fontSizes.add(m[1].toLowerCase());
  }

  return {
    path: docPath,
    colors,
    fonts,
    radii,
    fontSizes,
    hasTokens: colors.size > 0 || fonts.size > 0 || radii.size > 0 || fontSizes.size > 0,
  };
}
