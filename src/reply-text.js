'use strict';

// Default fixed reply, used when AUTO_REPLY_TEXT is missing or unusable.
const DEFAULT_REPLY_TEXT = 'شكراً لتواصلك معنا، سنكون سعداء بمساعدتك.';
// Messenger Send API limit for a text message.
const MAX_TEXT_LENGTH = 2000;

// Returns { text, source } where source is 'env' | 'default' | 'default_too_long'.
function resolveReplyText(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { text: DEFAULT_REPLY_TEXT, source: 'default' };
  }
  const text = raw.trim();
  if ([...text].length > MAX_TEXT_LENGTH) {
    return { text: DEFAULT_REPLY_TEXT, source: 'default_too_long' };
  }
  return { text, source: 'env' };
}

module.exports = { DEFAULT_REPLY_TEXT, MAX_TEXT_LENGTH, resolveReplyText };
