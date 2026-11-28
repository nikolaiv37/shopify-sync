/**
 * Supplier health snapshot for the home dashboard.
 *
 * READ-ONLY against the catalog: loads each feed, the shared Shopify variant
 * index and the inventory history, then summarises per supplier. The only
 * write is the snapshot itself (an app-owned metafield), so the home page can
 * show yesterday's numbers instantly and the inventory sync can compare feed
 * size against it.
 */

import { getSupplier, SUPPLIERS } from './suppliers/index.js';
import { loadSupplierFeed } from './suppliers/shared/feed-source.js';
import { normalizeRecords } from './inventory/feeds.js';
import { createInventoryStore } from './inventory/shopify.js';
import { scanSupplierOverview } from './missing-products/dashboard.js';
import { previewSkuMigration } from './sku/dashboard.js';
import { getVariantIndex } from './shopify/variants.js';

export const HEALTH_VERSION = 1;
const STALE_SYNC_DAYS = 7;

async function section(fn) {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function daysSince(iso, now) {
  if (!iso) return null;
  return Math.floor((now - new Date(iso).getTime()) / 86_400_000);
}

export async function computeHealth({ store = createInventoryStore(), now = Date.now() } = {}) {
  const started = Date.now();
  // Warm the shared index once; every section below reuses it.
  await getVariantIndex({ fresh: true });
  let history = [];
  try { history = await store.history(); } catch { history = []; }

  const suppliers = {};
  for (const key of Object.keys(SUPPLIERS)) {
    const adapter = getSupplier(key);
    const feed = await section(async () => {
      const loaded = await loadSupplierFeed(adapter);
      const records = normalizeRecords(key, loaded.products);
      const valid = records.filter((r) => r.quantity != null);
      return {
        source: loaded.source,
        snapshotAt: loaded.snapshotAt,
        productCount: records.length,
        zeroShare: valid.length ? valid.filter((r) => r.quantity === 0).length / valid.length : 0,
      };
    });
    const missing = await section(async () => {
      const overview = await scanSupplierOverview({ supplierKey: key });
      return { missing: overview.totals.missing, missingInStock: overview.totals.missingInStock, otherVendor: overview.totals.otherVendor, categoriesWithMissing: overview.totals.categoriesWithMissing };
    });
    const sku = await section(async () => {
      const preview = await previewSkuMigration({ supplierKey: key });
      return { toChange: preview.summary.toChange, conflicts: preview.summary.conflicts, alreadyChanged: preview.summary.alreadyChanged };
    });
    const runs = history.filter((run) => run.supplier === key && run.operation === 'inventory');
    const lastSuccess = runs.find((run) => run.status === 'complete' && run.totals?.errors === 0);
    const inventory = {
      ok: true,
      lastSuccessAt: lastSuccess?.finishedAt || null,
      lastRunAt: runs[0]?.finishedAt || null,
      lastRunStatus: runs[0]?.status || null,
      daysSinceSync: daysSince(lastSuccess?.finishedAt, now),
      stale: !lastSuccess || daysSince(lastSuccess.finishedAt, now) > STALE_SYNC_DAYS,
    };
    suppliers[key] = { key, name: adapter.config.name, vendor: adapter.config.vendor, feed, inventory, missing, sku };
  }

  return { version: HEALTH_VERSION, generatedAt: new Date(now).toISOString(), durationMs: Date.now() - started, staleSyncDays: STALE_SYNC_DAYS, suppliers };
}

/** Compute and persist. Used by the daily cron and the "Обнови" button. */
export async function refreshHealth({ store = createInventoryStore() } = {}) {
  const snapshot = await computeHealth({ store });
  await store.saveHealthSnapshot(snapshot);
  return snapshot;
}

export async function readHealth({ store = createInventoryStore() } = {}) {
  return store.readHealthSnapshot();
}
