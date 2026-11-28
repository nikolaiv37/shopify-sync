/**
 * Price signals & margin — READ-ONLY.
 *
 * For every supplier product that exists in Shopify (same vendor, unique SKU)
 * compare the current Shopify price with today's wholesale price in the feed:
 *   - loss          selling price below wholesale
 *   - low-margin    selling ÷ wholesale under the chosen minimum
 *   - underpriced   the store's own rule would give a higher price today
 *                   (the supplier raised the wholesale price)
 *   - overpriced    the rule would give a lower price (supplier lowered it)
 *   - compare-issue crossed-out price not above the selling price
 * The "rule" is the store's dominant selling multiplier, measured, not assumed.
 */

import { getSupplier } from './suppliers/index.js';
import { loadSupplierFeed } from './suppliers/shared/feed-source.js';
import { getVariantIndex } from './shopify/variants.js';
import { createShopifyClient } from './shopify/client.js';
import { parseShopifyMoney, parseSourcePrice, round2 } from './pricing/pricing-config.js';

export const PRICE_APPLY_SUPPLIERS = new Set(['megapap']);
const DRIFT_TOLERANCE = 0.02;
const RULE_MIN_SHARE = 0.5;

const bucket = (n) => Math.round(n * 20) / 20;

function dominant(map) {
  let best = null;
  for (const [value, n] of map) if (!best || n > best.n) best = { value, n };
  return best;
}

/** Pure core, exported for tests. */
export function classifyPriceSignals({ products, bySku, vendor, minMultiplier = 1.3 }) {
  const matched = [];
  const seen = new Map();
  for (const p of products) if (p.sku) seen.set(p.sku, (seen.get(p.sku) || 0) + 1);

  for (const p of products) {
    if (!p.sku || seen.get(p.sku) > 1 || !p.wholesale) continue;
    const rows = (bySku.get(p.sku) || []).filter((r) => !vendor || !r.vendor || r.vendor === vendor);
    if (rows.length !== 1) continue;
    const v = rows[0];
    const price = parseShopifyMoney(v.currentPrice);
    if (price == null || price <= 0) continue;
    const compareAt = parseShopifyMoney(v.currentCompareAt);
    matched.push({
      sku: p.sku, title: v.productTitle || p.title, category: p.category || 'Без категория', variantId: v.variantId, productId: v.productId,
      status: v.productStatus, wholesale: p.wholesale, price, compareAt, multiplier: price / p.wholesale, margin: (price - p.wholesale) / price,
    });
  }

  const sellBuckets = new Map();
  const cmpBuckets = new Map();
  for (const m of matched) {
    sellBuckets.set(bucket(m.multiplier), (sellBuckets.get(bucket(m.multiplier)) || 0) + 1);
    if (m.compareAt && m.compareAt > m.price) {
      const c = bucket(m.compareAt / m.wholesale);
      cmpBuckets.set(c, (cmpBuckets.get(c) || 0) + 1);
    }
  }
  const sellRule = dominant(sellBuckets);
  const cmpRule = dominant(cmpBuckets);
  // Drift only means something when one rule clearly dominates the store.
  const reliable = !!sellRule && matched.length > 0 && sellRule.n / matched.length >= RULE_MIN_SHARE;

  const counts = { loss: 0, low: 0, underpriced: 0, overpriced: 0, compareIssue: 0 };
  const categories = new Map();
  const signals = [];
  let marginSum = 0;
  for (const m of matched) {
    const flags = [];
    if (m.price < m.wholesale) flags.push('loss');
    else if (m.multiplier < minMultiplier) flags.push('low');
    const expected = reliable ? round2(m.wholesale * sellRule.value) : null;
    const drift = expected != null ? (expected - m.price) / m.price : 0;
    if (drift > DRIFT_TOLERANCE) flags.push('underpriced');
    else if (drift < -DRIFT_TOLERANCE) flags.push('overpriced');
    if (m.compareAt != null && m.compareAt > 0 && m.compareAt <= m.price) flags.push('compare-issue');
    for (const f of flags) counts[f === 'compare-issue' ? 'compareIssue' : f]++;
    marginSum += m.margin;

    const cat = categories.get(m.category) || { category: m.category, products: 0, marginSum: 0, low: 0, underpriced: 0 };
    cat.products++;
    cat.marginSum += m.margin;
    if (flags.includes('loss') || flags.includes('low')) cat.low++;
    if (flags.includes('underpriced')) cat.underpriced++;
    categories.set(m.category, cat);

    if (flags.length) signals.push({ ...m, expected, drift: round2(drift * 1000) / 1000, flags });
  }

  const severity = (s) => (s.flags.includes('loss') ? 0 : s.flags.includes('low') ? 1 : s.flags.includes('underpriced') ? 2 : 3);
  signals.sort((a, b) => severity(a) - severity(b) || Math.abs(b.drift) - Math.abs(a.drift));

  return {
    matched: matched.length,
    avgMargin: matched.length ? marginSum / matched.length : 0,
    rule: { selling: sellRule?.value ?? null, sellingShare: sellRule && matched.length ? sellRule.n / matched.length : 0, compare: cmpRule?.value ?? null, reliable },
    minMultiplier,
    counts,
    categories: Array.from(categories.values())
      .map((c) => ({ category: c.category, products: c.products, avgMargin: c.marginSum / c.products, low: c.low, underpriced: c.underpriced }))
      .sort((a, b) => b.products - a.products),
    signals,
  };
}

export async function computePriceSignals({ supplierKey, minMultiplier = 1.3, createClient = createShopifyClient } = {}) {
  const adapter = getSupplier(supplierKey);
  const min = Number(minMultiplier);
  if (!Number.isFinite(min) || min <= 0 || min > 10) throw Object.assign(new Error('Невалиден минимален коефициент.'), { statusCode: 400 });
  const feed = await loadSupplierFeed(adapter);
  const products = feed.products.map((node) => {
    const p = adapter.extractProduct(node);
    return {
      sku: String(p.sku || '').trim(),
      title: p.title || '',
      wholesale: parseSourcePrice(p.wholesalePrice),
      category: p.categories?.[p.categories.length - 1]?.text || '',
    };
  });
  const index = await getVariantIndex({ createClient });
  const result = classifyPriceSignals({ products, bySku: index.bySku, vendor: adapter.config.vendor, minMultiplier: min });
  return {
    supplier: supplierKey,
    supplierName: adapter.config.name,
    vendor: adapter.config.vendor,
    applyEnabled: PRICE_APPLY_SUPPLIERS.has(supplierKey),
    feedSnapshotAt: feed.snapshotAt,
    generatedAt: new Date().toISOString(),
    ...result,
    signals: result.signals.slice(0, 3000),
    signalsTotal: result.signals.length,
  };
}
