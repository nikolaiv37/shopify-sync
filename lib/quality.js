/**
 * Catalog quality — scans every Shopify product once (cached for 10 minutes)
 * and groups them by problem. Read-only, except for the explicit, confirmed
 * bulk status change (publish / hide).
 */

import { createShopifyClient } from './shopify/client.js';
import { invalidateVariantIndex } from './shopify/variants.js';

const CACHE_MS = 10 * 60 * 1000;
export const STATUS_BATCH_MAX = 50;
let cache = null;

export const ISSUES = Object.freeze({
  'no-image': { label: 'Без снимка', critical: true },
  'no-description': { label: 'Без описание', critical: true },
  untranslated: { label: 'Непреведено заглавие', critical: true },
  'no-type': { label: 'Без тип', critical: true },
  'zero-price': { label: 'Нулева цена', critical: true },
  'compare-issue': { label: 'Зачеркната ≤ продажна', critical: true },
  'short-description': { label: 'Кратко описание', critical: false },
  'no-tags': { label: 'Без тагове', critical: false },
  draft: { label: 'Чернови', critical: false },
  'out-of-stock': { label: 'Активни без наличност', critical: false },
});

const CYRILLIC = /[Ѐ-ӿ]/;
const GREEK = /[Ͱ-Ͽ]/;
// Φ/φ is used as the diameter sign in Bulgarian titles too ("Φ52mm"), so it never counts as Greek.
export const isForeignText = (text) => { const t = String(text || '').replace(/[Φφ]/g, ''); return !!t.trim() && (GREEK.test(t) || !CYRILLIC.test(t)); };
export const isUntranslated = (title) => isForeignText(title);

const QUERY = `query qualityScan($cursor: String) {
  products(first: 250, after: $cursor) {
    nodes {
      id title handle status vendor productType tags totalInventory updatedAt
      description(truncateAt: 160)
      mediaCount { count }
      featuredMedia { preview { image { url(transform: { maxWidth: 96 }) } } }
      priceRangeV2 { minVariantPrice { amount } }
      compareAtPriceRange { minVariantCompareAtPrice { amount } }
      variantsCount { count }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** Pure: product node → compact row with its issues. Exported for tests. */
export function productIssues(node) {
  const price = Number.parseFloat(node.priceRangeV2?.minVariantPrice?.amount ?? '0') || 0;
  const compareAt = Number.parseFloat(node.compareAtPriceRange?.minVariantCompareAtPrice?.amount ?? '0') || 0;
  const desc = String(node.description || '').trim();
  const issues = [];
  if (!(node.mediaCount?.count > 0)) issues.push('no-image');
  if (!desc) issues.push('no-description');
  else if (desc.length < 80) issues.push('short-description');
  if (isUntranslated(node.title)) issues.push('untranslated');
  if (!String(node.productType || '').trim()) issues.push('no-type');
  if (price <= 0) issues.push('zero-price');
  if (compareAt > 0 && compareAt <= price) issues.push('compare-issue');
  if (!node.tags?.length) issues.push('no-tags');
  if (node.status === 'DRAFT') issues.push('draft');
  if (node.status === 'ACTIVE' && (node.totalInventory ?? 0) <= 0) issues.push('out-of-stock');
  return {
    id: node.id, title: node.title, handle: node.handle, status: node.status, vendor: node.vendor || '', type: node.productType || '',
    inventory: node.totalInventory ?? 0, media: node.mediaCount?.count ?? 0, image: node.featuredMedia?.preview?.image?.url || null,
    price, compareAt: compareAt || null, variants: node.variantsCount?.count ?? 1, description: desc.slice(0, 160), updatedAt: node.updatedAt, issues,
  };
}

/** Pure: rows → summary (score, issue counts, per vendor). Exported for tests. */
export function summarizeQuality(rows) {
  const active = rows.filter((r) => r.status === 'ACTIVE');
  const critical = (r) => r.issues.some((i) => ISSUES[i]?.critical && i !== 'draft');
  const healthyActive = active.filter((r) => !critical(r)).length;
  const counts = Object.fromEntries(Object.keys(ISSUES).map((k) => [k, 0]));
  const activeCounts = Object.fromEntries(Object.keys(ISSUES).map((k) => [k, 0]));
  const vendors = new Map();
  for (const r of rows) {
    for (const i of r.issues) {
      counts[i]++;
      if (r.status === 'ACTIVE') activeCounts[i]++;
    }
    const v = vendors.get(r.vendor || '—') || { vendor: r.vendor || '—', products: 0, active: 0, healthy: 0 };
    v.products++;
    if (r.status === 'ACTIVE') { v.active++; if (!critical(r)) v.healthy++; }
    vendors.set(v.vendor, v);
  }
  return {
    products: rows.length,
    active: active.length,
    drafts: rows.filter((r) => r.status === 'DRAFT').length,
    archived: rows.filter((r) => r.status === 'ARCHIVED').length,
    score: active.length ? Math.round((healthyActive / active.length) * 100) : 100,
    healthyActive,
    counts,
    activeCounts,
    vendors: Array.from(vendors.values()).sort((a, b) => b.products - a.products),
  };
}

export async function scanCatalog({ fresh = false, createClient = createShopifyClient } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache;
  const client = createClient();
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const d = await client.gqlWithRetry(QUERY, { cursor }, `quality page ${page + 1}`);
    for (const node of d.products.nodes) rows.push(productIssues(node));
    if (!d.products.pageInfo.hasNextPage) break;
    cursor = d.products.pageInfo.endCursor;
  }
  cache = { at: Date.now(), generatedAt: new Date().toISOString(), rows };
  return cache;
}

export function invalidateQuality() { cache = null; }
export function cachedRows() { return cache?.rows || null; }

export async function qualitySummary({ fresh = false } = {}) {
  const scan = await scanCatalog({ fresh });
  const storeHandle = String(process.env.SHOPIFY_STORE_DOMAIN || '').replace(/\.myshopify\.com$/, '') || null;
  return { generatedAt: scan.generatedAt, storeHandle, issues: ISSUES, ...summarizeQuality(scan.rows) };
}

export async function qualityList({ issue, status = 'all', vendor = '', search = '', offset = 0, limit = 50 } = {}) {
  if (issue && !ISSUES[issue]) throw Object.assign(new Error('Непознат проблем.'), { statusCode: 400 });
  const scan = await scanCatalog();
  const q = String(search || '').trim().toLocaleLowerCase();
  const rows = scan.rows.filter((r) =>
    (!issue || r.issues.includes(issue))
    && (status === 'all' || r.status === status)
    && (!vendor || r.vendor === vendor)
    && (!q || r.title.toLocaleLowerCase().includes(q) || r.handle.includes(q)));
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.min(200, Math.max(1, Number(limit) || 50));
  return { generatedAt: scan.generatedAt, total: rows.length, offset: start, rows: rows.slice(start, start + size), ids: rows.length <= 2000 ? rows.map((r) => r.id) : null };
}

const STATUS_MUTATION = `mutation qualityStatus($product: ProductUpdateInput!) {
  productUpdate(product: $product) { product { id status } userErrors { field message } }
}`;

export async function setProductStatus({ productIds, status, confirm, createClient = createShopifyClient } = {}) {
  if (confirm !== true) throw Object.assign(new Error('Операцията изисква потвърждение.'), { statusCode: 400 });
  if (!['ACTIVE', 'DRAFT'].includes(status)) throw Object.assign(new Error('Невалиден статус.'), { statusCode: 400 });
  const ids = Array.from(new Set((productIds || []).filter((id) => /^gid:\/\/shopify\/Product\/\d+$/.test(id))));
  if (!ids.length) throw Object.assign(new Error('Изберете продукти.'), { statusCode: 400 });
  if (ids.length > STATUS_BATCH_MAX) throw Object.assign(new Error(`Максимум ${STATUS_BATCH_MAX} на партида.`), { statusCode: 400 });
  const client = createClient();
  const results = [];
  for (const id of ids) {
    try {
      const d = await client.gql(STATUS_MUTATION, { product: { id, status } });
      const errors = d.productUpdate?.userErrors || [];
      if (errors.length || d.productUpdate?.product?.status !== status) results.push({ id, status: 'failed', reason: errors.map((e) => e.message).join('; ') || 'not-confirmed' });
      else results.push({ id, status: 'success' });
    } catch (error) {
      results.push({ id, status: 'failed', reason: error.message });
      break;
    }
  }
  // Keep the cached scan in step with what we just changed.
  if (cache) for (const r of cache.rows) {
    if (results.some((x) => x.id === r.id && x.status === 'success')) {
      r.status = status;
      r.issues = r.issues.filter((i) => i !== 'draft' && i !== 'out-of-stock');
      if (status === 'DRAFT') r.issues.push('draft');
      else if (r.inventory <= 0) r.issues.push('out-of-stock');
    }
  }
  invalidateVariantIndex();
  return { results, counts: { ok: results.filter((r) => r.status === 'success').length, failed: results.filter((r) => r.status === 'failed').length } };
}
