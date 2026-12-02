// lib/providers/shared/cache.js — Bounded TTL cache + inflight request deduplication with epoch guard.

function createProviderCache({ ttlMs = 5000, maxSize = 200, normalizeKey = (k) => String(k || '').trim() } = {}) {
  const apiCache = new Map();
  const apiInflight = new Map();
  let cacheEpoch = 0;

  function get(cacheKey) {
    const cached = apiCache.get(cacheKey);
    if (!cached) return undefined;
    if (Date.now() - cached.ts < ttlMs) return cached.data;
    apiCache.delete(cacheKey);
    return undefined;
  }

  function set(cacheKey, data) {
    if (apiCache.size >= maxSize) {
      const oldestKey = apiCache.keys().next().value;
      if (oldestKey !== undefined) apiCache.delete(oldestKey);
    }
    apiCache.set(cacheKey, { ts: Date.now(), data });
  }

  async function getOrFetch(cacheKey, fetcher, { noCache = false } = {}) {
    if (!noCache) {
      const cached = get(cacheKey);
      if (cached !== undefined) return cached;
      if (apiInflight.has(cacheKey)) return apiInflight.get(cacheKey);
    }

    const startEpoch = cacheEpoch;
    const promise = (async () => {
      try {
        const data = await fetcher();
        if (!noCache && startEpoch === cacheEpoch) {
          set(cacheKey, data);
        }
        return data;
      } finally {
        if (apiInflight.get(cacheKey) === promise) {
          apiInflight.delete(cacheKey);
        }
      }
    })();

    if (!noCache) {
      apiInflight.set(cacheKey, promise);
    }
    return promise;
  }

  function invalidate(rawUsername) {
    cacheEpoch++;
    if (!rawUsername) {
      apiCache.clear();
      apiInflight.clear();
      return;
    }
    const key = normalizeKey(rawUsername);
    if (!key) return;
    for (const k of apiCache.keys()) {
      if (k === key || k.endsWith(`:${key}`)) apiCache.delete(k);
    }
    for (const k of apiInflight.keys()) {
      if (k === key || k.endsWith(`:${key}`)) apiInflight.delete(k);
    }
  }

  return {
    get,
    set,
    getOrFetch,
    invalidate,
    get epoch() { return cacheEpoch; },
  };
}

module.exports = {
  createProviderCache,
};
