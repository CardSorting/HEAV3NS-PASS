// Inline ignore directive parser & unused-ignore tracker
// Supports both `heav3ns-disable*` and backwards-compatible `impeccable-disable*`
// Forms:
//   <!-- heav3ns-disable rule-a, rule-b: reason -->       (file-wide)
//   /* heav3ns-disable-next-line overused-font: brand */  (next line)
//   // heav3ns-disable-line gradient-text                 (same line)
//   {/* impeccable-disable-next-line dark-glow */}        (JSX compat)

const DIRECTIVE_RE =
  /^(?:<!--|\{\/\*|\/\*|\/\/)\s*(?:heav3ns|impeccable)-disable(?:-(next-line|line))?(?:\s+(.+?))?(?:\s*(?:-->|\*\/\}|\*\/|$))/i;

/**
 * Find comment segments on a single line, ignoring delimiters inside string literals.
 */
function extractCommentSlices(lineText) {
  const slices = [];
  let inQuote = null;
  let escaped = false;

  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    const next = lineText[i + 1];

    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      inQuote = ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      slices.push(lineText.slice(i));
      break;
    }
    if (ch === "/" && next === "*") {
      const end = lineText.indexOf("*/", i + 2);
      slices.push(end >= 0 ? lineText.slice(i, end + 2) : lineText.slice(i));
      i = end >= 0 ? end + 1 : lineText.length;
      continue;
    }
    if (ch === "<" && lineText.startsWith("<!--", i)) {
      const end = lineText.indexOf("-->", i + 4);
      slices.push(end >= 0 ? lineText.slice(i, end + 3) : lineText.slice(i));
      i = end >= 0 ? end + 2 : lineText.length;
      continue;
    }
    if (ch === "{" && lineText.startsWith("{/*", i)) {
      const end = lineText.indexOf("*/}", i + 3);
      slices.push(end >= 0 ? lineText.slice(i, end + 3) : lineText.slice(i));
      i = end >= 0 ? end + 2 : lineText.length;
      continue;
    }
  }
  return slices;
}

/**
 * Parse all real comment ignore directives in a source string (skips string literals & doc templates).
 */
export function parseIgnores(content) {
  const directives = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    if (!lineText.includes("disable")) continue;

    const commentSlices = extractCommentSlices(lineText);
    for (const slice of commentSlices) {
      // Skip doc-example template placeholders like `rule-a`, `${rule.id}`, `<rule>`
      if (slice.includes("${") || /\brule-[ab]\b/i.test(slice) || slice.includes("<reason>")) continue;

      const match = DIRECTIVE_RE.exec(slice.trim());
      if (match) {
        const mode = match[1] ? match[1].toLowerCase() : "file";
        const rest = (match[2] || "").trim();
        const colonIdx = rest.indexOf(":");
        const rulesPart = colonIdx >= 0 ? rest.slice(0, colonIdx).trim() : rest;
        const reason = colonIdx >= 0 ? rest.slice(colonIdx + 1).trim() : "";

        let rules = null; // null means wildcard (all rules)
        if (rulesPart && rulesPart !== "*") {
          const parsed = rulesPart
            .split(/[,\s]+/)
            .map((r) => r.trim().toLowerCase())
            .filter((r) => r && /^[a-z0-9][a-z0-9/_-]*$/.test(r));
          if (parsed.length > 0) rules = new Set(parsed);
        }

        const lineNum = i + 1;
        directives.push({
          kind: mode,
          line: lineNum,
          targetLine: mode === "line" ? lineNum : mode === "next-line" ? lineNum + 1 : null,
          rules,
          reason,
          raw: match[0].trim(),
          used: false,
        });
      }
    }
  }

  return directives;
}

/**
 * Apply inline ignore directives to a list of findings.
 * Marks matching directives as `used = true` and returns { kept, suppressed, unused }.
 */
export function applyIgnores(findings, directives) {
  const kept = [];
  const suppressed = [];

  for (const finding of findings) {
    let matchedDirective = null;
    for (const d of directives) {
      const ruleMatches = d.rules === null || d.rules.has(finding.ruleId);
      if (!ruleMatches) continue;
      if (d.kind === "file") {
        matchedDirective = d;
        break;
      }
      if (d.targetLine === finding.line) {
        matchedDirective = d;
        break;
      }
    }
    if (matchedDirective) {
      matchedDirective.used = true;
      suppressed.push({ finding, directive: matchedDirective });
    } else {
      kept.push(finding);
    }
  }

  const unused = directives.filter((d) => !d.used);
  return { kept, suppressed, unused };
}
