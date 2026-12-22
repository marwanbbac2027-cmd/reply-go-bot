'use strict';

// Normalisation used for every text comparison: case-insensitive, Arabic
// diacritics/tatweel removed, alef/ya/ta-marbuta variants unified, Latin accents
// stripped (é = e), whitespace collapsed.
function normalize(input) {
  return String(input == null ? '' : input)
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640\u0300-\u036F]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// "a, b\nc،d" -> ['a','b','c','d'] (normalised, empties removed, max 50)
function parseList(raw) {
  return String(raw == null ? '' : raw)
    .split(/[\n,،;؛]+/)
    .map(normalize)
    .filter(Boolean)
    .slice(0, 50);
}

const OPS = ['contains', 'equals', 'starts_with', 'ends_with', 'contains_any', 'contains_all'];

// Evaluates one rule {op, value} against the incoming text.
function matchRule(rule, text) {
  const t = normalize(text);
  switch (rule.op) {
    case 'contains': {
      const v = normalize(rule.value);
      return v !== '' && t.includes(v);
    }
    case 'equals': {
      const v = normalize(rule.value);
      return v !== '' && t === v;
    }
    case 'starts_with': {
      const v = normalize(rule.value);
      return v !== '' && t.startsWith(v);
    }
    case 'ends_with': {
      const v = normalize(rule.value);
      return v !== '' && t.endsWith(v);
    }
    case 'contains_any': {
      const l = parseList(rule.value);
      return l.length > 0 && l.some((v) => t.includes(v));
    }
    case 'contains_all': {
      const l = parseList(rule.value);
      return l.length > 0 && l.every((v) => t.includes(v));
    }
    default:
      return false;
  }
}

function evaluateCondition(config, text) {
  const rules = (config && config.rules) || [];
  if (!rules.length) return false;
  return config.combine === 'any' ? rules.some((r) => matchRule(r, text)) : rules.every((r) => matchRule(r, text));
}

module.exports = { normalize, parseList, matchRule, evaluateCondition, OPS };
