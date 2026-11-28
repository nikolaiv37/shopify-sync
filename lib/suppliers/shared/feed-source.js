/**
 * Resolve and load a supplier XML feed for the read-only dashboard tools
 * (Missing Products, SKU migration).
 *
 * Priority:
 *   1. Live feed URL from env (same variables Inventory Sync uses), so the
 *      deployed dashboard sees today's feed and the current <sku>/<ItemCode>.
 *   2. Local XML file in the repo root (dev convenience; gitignored and never
 *      deployed).
 *
 * Results are cached per supplier for `ttlMs`; a local file is also re-read
 * when its mtime changes.
 */

import fs from 'node:fs/promises';

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 60_000;
const cache = new Map();
const inflight = new Map();

function envNames(adapter) {
  const raw = adapter.config.feedUrlEnv;
  return (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
}

/** Where this supplier's feed would come from right now (no I/O beyond fs.access). */
export async function resolveFeedSource(adapter, { env = process.env } = {}) {
  const envName = envNames(adapter).find((name) => typeof env[name] === 'string' && env[name].trim());
  if (envName) return { type: 'url', envName, url: env[envName].trim() };
  const filePath = adapter.config.defaultXml;
  try {
    await fs.access(filePath);
    return { type: 'file', path: filePath };
  } catch {
    return null;
  }
}

/** Human-readable reason shown when no feed is configured for a supplier. */
export function missingFeedMessage(adapter) {
  const names = envNames(adapter);
  return `${adapter.config.name}: няма конфигуриран фийд (${names.length ? names.join(' или ') : 'няма URL променлива'}) и липсва локален XML файл.`;
}

/**
 * Load and parse a supplier feed.
 * @returns {Promise<{ products: object[], source: 'url'|'file', sourceLabel: string, snapshotAt: string, cacheKey: string, loadedAt: number }>}
 */
export async function loadSupplierFeed(adapter, { env = process.env, fetchImpl = fetch, ttlMs = DEFAULT_TTL_MS } = {}) {
  const source = await resolveFeedSource(adapter, { env });
  if (!source) {
    throw Object.assign(new Error(missingFeedMessage(adapter)), { statusCode: 503 });
  }

  const key = adapter.config.key;
  const cached = cache.get(key);
  let mtimeMs = null;
  if (source.type === 'file') mtimeMs = (await fs.stat(source.path)).mtimeMs;
  const sourceId = source.type === 'url' ? `url:${source.envName}` : `file:${source.path}`;
  if (
    cached &&
    cached.sourceId === sourceId &&
    cached.mtimeMs === mtimeMs &&
    Date.now() - cached.loadedAt < ttlMs
  ) {
    return cached.value;
  }

  // Two dashboard requests (categories + scan) must not download a 50MB feed twice.
  const pending = inflight.get(key);
  if (pending && pending.sourceId === sourceId) return pending.promise;
  const promise = fetchAndParse(adapter, source, { fetchImpl, mtimeMs, sourceId })
    .finally(() => inflight.delete(key));
  inflight.set(key, { sourceId, promise });
  return promise;
}

async function fetchAndParse(adapter, source, { fetchImpl, mtimeMs, sourceId }) {
  const key = adapter.config.key;
  let xmlText;
  let snapshotAt;
  if (source.type === 'url') {
    const response = await fetchImpl(source.url, {
      headers: { 'User-Agent': 'mebelcenter-dashboard' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`${adapter.config.name}: доставчикът върна HTTP ${response.status}.`), { statusCode: 502 });
    }
    xmlText = await response.text();
    snapshotAt = new Date().toISOString();
  } else {
    xmlText = await fs.readFile(source.path, 'utf8');
    snapshotAt = new Date(mtimeMs).toISOString();
  }

  const products = adapter.parseProducts(xmlText);
  if (!products.length) {
    throw Object.assign(new Error(`${adapter.config.name}: празен каталог.`), { statusCode: 502 });
  }

  const loadedAt = Date.now();
  const value = {
    products,
    source: source.type,
    sourceLabel: source.type === 'url' ? source.envName : source.path.split('/').pop(),
    snapshotAt,
    loadedAt,
    cacheKey: `${sourceId}@${loadedAt}`,
  };
  cache.set(key, { sourceId, mtimeMs, loadedAt, value });
  return value;
}

/** Test helper. */
export function clearFeedCache() {
  cache.clear();
  inflight.clear();
}
