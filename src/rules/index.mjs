import { SLOP_RULES } from "./slop.mjs";
import { QUALITY_RULES } from "./quality.mjs";
import { A11Y_MOTION_TOKEN_RULES } from "./a11y-motion-tokens.mjs";

export const ALL_RULES = [...SLOP_RULES, ...QUALITY_RULES, ...A11Y_MOTION_TOKEN_RULES];

const RULE_MAP = new Map(ALL_RULES.map((r) => [r.id, r]));

export const IMMEDIATE_TIER_RULES = new Set(ALL_RULES.filter((r) => r.immediate).map((r) => r.id));

export function getRule(id) {
  return RULE_MAP.get(id) || null;
}

export function listRules({ category = null, fixableOnly = false, immediateOnly = false } = {}) {
  return ALL_RULES.filter((r) => {
    if (category && r.category !== category) return false;
    if (fixableOnly && !r.fixable) return false;
    if (immediateOnly && !r.immediate) return false;
    return true;
  });
}
