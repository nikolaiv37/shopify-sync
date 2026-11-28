/**
 * Read-only Shopify variant index for missing-product comparison.
 *
 * Paginates every product variant and builds SKU + barcode lookup maps so the
 * compare step can decide which supplier products already exist in the store.
 * No mutations.
 */

import { createShopifyClient } from './client.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Same app-owned metafield Inventory V2 writes after a verified mapping.
const IDENTITY_NAMESPACE = '$app:mebelcenter_inventory';
const IDENTITY_KEY = 'supplier_identity';
const INDEX_TTL_MS = 3 * 60 * 1000;
let indexCache = null;

function parseIdentity(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed?.version !== 1 || !parsed.suppliers || typeof parsed.suppliers !== 'object') return null;
    return parsed.suppliers;
  } catch {
    return null;
  }
}

/**
 * Fetch all Shopify variants and index them by SKU and by barcode.
 *
 * @param {{ gqlWithRetry: Function }} client - from createShopifyClient()
 * @param {{ onProgress?: (info: {page:number,total:number}) => void }} [opts]
 * @returns {Promise<{ bySku: Map<string, object[]>, byBarcode: Map<string, object[]>, total: number }>}
 */
export async function fetchVariantIndex(client, opts = {}) {
  const bySku = new Map();
  const byBarcode = new Map();
  const byIdentity = new Map();
  const all = [];
  let cursor = null;
  let page = 0;
  let total = 0;

  for (;;) {
    page++;
    const data = await client.gqlWithRetry(
      `query variantIndex($cursor: String) {
        productVariants(first: 200, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            sku
            barcode
            price
            compareAtPrice
            product { id vendor title status handle }
            identity: metafield(namespace: "${IDENTITY_NAMESPACE}", key: "${IDENTITY_KEY}") { value }
          }
        }
      }`,
      { cursor },
      `variants page ${page}`,
    );

    for (const v of data.productVariants.nodes) {
      total++;
      const row = {
        variantId: v.id,
        productId: v.product?.id ?? null,
        vendor: v.product?.vendor ?? null,
        productTitle: v.product?.title ?? null,
        productStatus: v.product?.status ?? null,
        productHandle: v.product?.handle ?? null,
        sku: v.sku?.trim() || '',
        barcode: v.barcode?.trim() || '',
        currentPrice: v.price,
        currentCompareAt: v.compareAtPrice ?? null,
        identity: parseIdentity(v.identity?.value),
      };
      all.push(row);
      for (const [supplier, id] of Object.entries(row.identity || {})) {
        if (typeof id !== 'string' || !id) continue;
        const key = `${supplier}:${id}`;
        const list = byIdentity.get(key) ?? [];
        list.push(row);
        byIdentity.set(key, list);
      }
      const sku = v.sku?.trim();
      if (sku) {
        const list = bySku.get(sku) ?? [];
        list.push(row);
        bySku.set(sku, list);
      }
      const barcode = v.barcode?.trim();
      if (barcode) {
        const list = byBarcode.get(barcode) ?? [];
        list.push(row);
        byBarcode.set(barcode, list);
      }
    }

    if (typeof opts.onProgress === 'function') opts.onProgress({ page, total });
    if (!data.productVariants.pageInfo.hasNextPage) break;
    cursor = data.productVariants.pageInfo.endCursor;
    await sleep(120);
  }

  return { bySku, byBarcode, byIdentity, all, total, fetchedAt: new Date().toISOString() };
}

/**
 * Shared, short-lived variant index for the read-only dashboard previews.
 * Only the real Shopify client is cached (tests inject their own clients).
 * Every dashboard write path calls invalidateVariantIndex().
 */
export async function getVariantIndex({ createClient = createShopifyClient, fresh = false, onProgress } = {}) {
  if (createClient !== createShopifyClient) return fetchVariantIndex(createClient(), { onProgress });
  const now = Date.now();
  if (!fresh && indexCache && now - indexCache.loadedAt < INDEX_TTL_MS) return indexCache.promise;
  const promise = fetchVariantIndex(createClient(), { onProgress });
  indexCache = { loadedAt: now, promise };
  promise.catch(() => { if (indexCache?.promise === promise) indexCache = null; });
  return promise;
}

export function invalidateVariantIndex() {
  indexCache = null;
}

/**
 * Add variants the dashboard just created to the cached index, so the next
 * batch of the same run treats them as present without re-reading the whole
 * catalog. No-op when nothing is cached.
 */
export async function rememberCreatedVariants(rows) {
  if (!indexCache) return;
  let index;
  try { index = await indexCache.promise; } catch { return; }
  for (const row of rows) {
    index.all.push(row);
    index.total++;
    for (const [map, key] of [[index.bySku, row.sku], [index.byBarcode, row.barcode]]) {
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(row);
      map.set(key, list);
    }
  }
}

/**
 * Read the CURRENT state of specific variants by GID (short request, used for
 * per-batch stale-price verification). Returns a Map keyed by variant id.
 *
 * @param {{ gqlWithRetry: Function }} client
 * @param {string[]} ids - Shopify ProductVariant GIDs
 * @returns {Promise<Map<string, { variantId, sku, currentPrice, vendor, productId }>>}
 */
export async function fetchVariantsByIds(client, ids) {
  const out = new Map();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const data = await client.gqlWithRetry(
      `query variantsByIds($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on ProductVariant {
            id
            sku
            price
            compareAtPrice
            product { id vendor }
          }
        }
      }`,
      { ids: chunk },
      `variants-by-id ${i / 100 + 1}`,
    );
    for (const node of data.nodes || []) {
      if (!node?.id) continue;
      out.set(node.id, {
        variantId: node.id,
        sku: node.sku?.trim() ?? '',
        currentPrice: node.price,
        currentCompareAt: node.compareAtPrice ?? null,
        vendor: node.product?.vendor ?? null,
        productId: node.product?.id ?? null,
      });
    }
  }
  return out;
}
