'use strict';

// In-memory duplicate guard keyed by message id. Entries expire after ttlMs
// (default 24 h, matching the published privacy policy). Nothing is persisted.
class Dedupe {
  constructor({ ttlMs = 24 * 60 * 60 * 1000, maxSize = 100000, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
    this.now = now;
    this.map = new Map();
  }

  prune() {
    const t = this.now();
    for (const [k, exp] of this.map) {
      if (exp <= t) this.map.delete(k);
      else break; // insertion order == expiry order
    }
    while (this.map.size > this.maxSize) {
      this.map.delete(this.map.keys().next().value);
    }
  }

  // Returns true if the id is new (and records it); false if already seen.
  claim(id) {
    this.prune();
    if (this.map.has(id)) return false;
    this.map.set(id, this.now() + this.ttlMs);
    return true;
  }

  release(id) {
    this.map.delete(id);
  }
}

module.exports = { Dedupe };
