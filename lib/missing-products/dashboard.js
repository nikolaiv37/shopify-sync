import fs from 'node:fs/promises';
import { getSupplier, SUPPLIERS } from '../suppliers/index.js';
import { loadSupplierFeed, missingFeedMessage, resolveFeedSource } from '../suppliers/shared/feed-source.js';
import { createShopifyClient } from '../shopify/client.js';
import { getVariantIndex, invalidateVariantIndex } from '../shopify/variants.js';
import { compareMissing } from './compare.js';
import { loadCategoryMap } from './category-map.js';
import { normalizePrice } from './pricing.js';
import { SHOPIFY_COLUMNS, transformProduct } from './transform.js';
import { validateSummary } from './validate.js';
import { rowsToCsv } from './csv.js';

const SUPPLIER_KEYS = Object.freeze(Object.keys(SUPPLIERS));
const DEFAULT_MAX_EXPORT_IDENTIFIERS = 5000;

function readPositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const MAX_EXPORT_IDENTIFIERS = readPositiveIntEnv('MISSING_PRODUCTS_MAX_EXPORT_IDENTIFIERS', DEFAULT_MAX_EXPORT_IDENTIFIERS);

export function isSupportedSupplier(key) {
  return typeof key === 'string' && Object.hasOwn(SUPPLIERS, key);
}

export function assertSupportedSupplier(key) {
  if (!isSupportedSupplier(key)) {
    const error = new Error(`Unsupported supplier. Expected one of: ${SUPPLIER_KEYS.join(', ')}.`);
    error.statusCode = 400;
    throw error;
  }
}

export function makeCategoryId(categoryName) {
  return Buffer.from(String(categoryName), 'utf8').toString('base64url');
}

export function normalizeCategory(raw) {
  const name = String(raw?.text || '').trim();
  return {
    id: makeCategoryId(name),
    name,
    productCount: Number(raw?.count) || 0,
    level: raw?.level == null ? '' : String(raw.level),
  };
}

export function normalizeCategories(categories) {
  return categories
    .map(normalizeCategory)
    .filter((category) => category.name)
    .sort((a, b) => {
      if (b.productCount !== a.productCount) return b.productCount - a.productCount;
      return a.name.localeCompare(b.name);
    });
}

export function resolveCategorySelection(categories, categoryId) {
  const selected = categories.find((category) => category.id === categoryId);
  if (!selected) {
    const error = new Error('Selected category is not available for this supplier.');
    error.statusCode = 400;
    throw error;
  }
  return selected;
}

const derivedCache = new WeakMap();

async function readSupplierFeed(adapter) {
  const feed = await loadSupplierFeed(adapter);
  let categories = derivedCache.get(feed.products);
  if (!categories) {
    categories = normalizeCategories(adapter.listCategories(feed.products));
    derivedCache.set(feed.products, categories);
  }
  return { ...feed, categories };
}

export async function listLoadableSuppliers() {
  const rows = [];
  for (const key of SUPPLIER_KEYS) {
    const adapter = getSupplier(key);
    const source = await resolveFeedSource(adapter);
    rows.push({
      key,
      name: adapter.config.name,
      vendor: adapter.config.vendor,
      available: Boolean(source),
      feedSource: source?.type ?? null,
      unavailableReason: source ? null : missingFeedMessage(adapter),
      priceMultiplier: adapter.config.priceMultiplier ?? null,
    });
  }
  return rows;
}

export async function listSupplierCategories(supplierKey) {
  assertSupportedSupplier(supplierKey);
  const adapter = getSupplier(supplierKey);
  const [parsed, labels] = await Promise.all([
    readSupplierFeed(adapter),
    loadCategoryLabels(adapter.config.categoryLabelsPath),
  ]);
  const separator = adapter.config.pathSeparator || ' > ';
  const categories = parsed.categories.map((category) => enrichCategoryLabel(category, labels, separator));
  return {
    supplier: supplierKey,
    supplierName: adapter.config.name,
    feed: feedInfo(parsed),
    categories,
  };
}

function feedInfo(parsed) {
  if (!parsed?.source) return null;
  return {
    source: parsed.source,
    sourceLabel: parsed.sourceLabel,
    snapshotAt: parsed.snapshotAt,
    productCount: parsed.products?.length || 0,
  };
}

async function loadCategoryLabels(labelsPath) {
  if (!labelsPath) return {};
  try {
    return JSON.parse(await fs.readFile(labelsPath, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

/** Split a raw supplier category string into trimmed segments. */
function categorySegments(rawName, separator) {
  return rawName.includes(separator)
    ? rawName.split(separator).map((part) => part.trim()).filter(Boolean)
    : [rawName];
}

/** Bulgarian display label for a raw supplier category (leaf), or the raw leaf. */
function translateCategoryLeaf(rawName, labels, separator) {
  if (!rawName) return '';
  const segments = categorySegments(rawName, separator);
  const leafRaw = segments[segments.length - 1];
  return labels[leafRaw] || labels[rawName] || leafRaw;
}

function enrichCategoryLabel(category, labels, separator) {
  const rawName = category.name;
  const rawSegments = categorySegments(rawName, separator);
  const leafRaw = rawSegments[rawSegments.length - 1];
  const parentRawSegments = rawSegments.slice(0, -1);

  const leafDisplay = labels[leafRaw] || labels[rawName] || leafRaw;
  const parentDisplaySegments = parentRawSegments.map((segment) => labels[segment] || segment);

  const parentPath = parentDisplaySegments.join(' › ');
  const parentPathOriginal = parentRawSegments.join(' › ');

  return {
    ...category,
    displayName: leafDisplay,
    originalName: leafRaw,
    originalPath: rawName,
    parentPath,
    parentPathOriginal,
    hasTranslation: leafDisplay !== leafRaw,
    hasParent: parentDisplaySegments.length > 0,
  };
}

function firstCategoryName(product, fallback) {
  return product.categories?.[product.categories.length - 1]?.text || fallback || '';
}

export function productIdentifier(product) {
  return `${product.supplier}:${product.sku}`;
}

function matchRow(product) {
  const variant = product.matchedVariant || {};
  return {
    id: productIdentifier(product),
    supplierSku: String(product.sku || ''),
    title: product.title || '',
    matchKind: product.matchKind,
    matchReason: product.matchReason,
    otherVendor: Boolean(product.otherVendor),
    shopifySku: variant.sku || '',
    shopifyTitle: variant.productTitle || '',
    shopifyVendor: variant.vendor || '',
    shopifyProductId: variant.productId || '',
  };
}

function validationState(validation) {
  if (!validation.ok) return 'blocked';
  if (validation.warnings.length) return 'warning';
  return 'valid';
}

function normalizeMissingRow(product, transformResult, validation, categoryName, categoryLabels = {}, separator = ' > ') {
  const firstRow = transformResult.rows[0] || {};
  const rawCategory = firstCategoryName(product, categoryName);
  return {
    id: productIdentifier(product),
    supplierSku: String(product.sku || ''),
    title: firstRow.Title || product.title || '',
    category: rawCategory,
    categoryDisplay: translateCategoryLeaf(rawCategory, categoryLabels, separator),
    supplierPrice: normalizePrice(product.wholesalePrice),
    shopifyPrice: transformResult.price || '',
    stock: product.stock == null ? '' : String(product.stock),
    availability: product.availability == null ? '' : String(product.availability),
    hasImages: Boolean(product.images?.length),
    imageCount: product.images?.length || 0,
    validationState: validationState(validation),
    importable: validation.ok,
    validationErrors: validation.errors,
    validationWarnings: validation.warnings,
    barcode: product.barcode == null ? '' : String(product.barcode),
    dimensions: product.dimensions || null,
    weightKg: product.weightKg == null ? '' : String(product.weightKg),
    typePreview: firstRow.Type || '',
    tagsPreview: firstRow.Tags ? String(firstRow.Tags).split(',').map((tag) => tag.trim()).filter(Boolean) : [],
    description: product.description || '',
    imageUrls: Array.isArray(product.images) ? product.images.filter(Boolean) : [],
  };
}

export async function buildMissingContext({
  supplierKey,
  categoryId,
  createClient = createShopifyClient,
  parsedFeed = null,
  categoryMapOverride = null,
} = {}) {
  assertSupportedSupplier(supplierKey);
  if (!categoryId || typeof categoryId !== 'string') {
    const error = new Error('categoryId is required.');
    error.statusCode = 400;
    throw error;
  }

  const adapter = getSupplier(supplierKey);
  const parsed = parsedFeed || {
    products: [],
    categories: [],
    ...(await readSupplierFeed(adapter)),
  };
  const feed = feedInfo(parsed);
  const category = resolveCategorySelection(parsed.categories, categoryId);
  const selected = parsed.products.filter((product) => adapter.matchesCategory(product, category.name));
  const canonical = selected.map((product) => adapter.extractProduct(product));
  const index = await getVariantIndex({ createClient });
  const comparison = compareMissing(canonical, index, adapter);
  const categoryMap = categoryMapOverride || (await loadCategoryMap(adapter.config.categoryMapPath));

  return { adapter, category, index, comparison, categoryMap, feed };
}

export async function scanMissingProducts({
  supplierKey,
  categoryId,
  createClient = createShopifyClient,
  parsedFeed = null,
  categoryMapOverride = null,
} = {}) {
  const started = Date.now();
  const warnings = [];
  const { adapter, category, index, comparison, categoryMap, feed } = await buildMissingContext({
    supplierKey,
    categoryId,
    createClient,
    parsedFeed,
    categoryMapOverride,
  });

  if (!comparison.missing.length) {
    warnings.push('В избраната категория няма липсващи продукти.');
  }

  const labels = await loadCategoryLabels(adapter.config.categoryLabelsPath);
  const separator = adapter.config.pathSeparator || ' > ';

  const missingProducts = comparison.missing.map((product) => {
    const transformed = transformProduct(product, {
      config: adapter.config,
      categoryMap,
      forcedCategory: category.name,
    });
    const summary = {
      sku: product.sku,
      title: transformed.rows[0]?.Title || product.title || '',
      type: transformed.rows[0]?.Type || '',
      price: transformed.price,
      images: product.images?.length || 0,
      mapped: transformed.mapped,
      warnings: transformed.warnings,
    };
    return normalizeMissingRow(product, transformed, validateSummary(summary), category.name, labels, separator);
  });

  const enrichedCategory = enrichCategoryLabel(category, labels, separator);

  return {
    supplier: supplierKey,
    supplierName: adapter.config.name,
    feed,
    category: {
      id: category.id,
      name: category.name,
      displayName: enrichedCategory.displayName,
      originalName: enrichedCategory.originalName,
      originalPath: enrichedCategory.originalPath,
      parentPath: enrichedCategory.parentPath,
      hasTranslation: enrichedCategory.hasTranslation,
      hasParent: enrichedCategory.hasParent,
    },
    totals: {
      supplierProducts: comparison.counts.total,
      alreadyInShopify: comparison.counts.present,
      missing: comparison.counts.missing,
      invalid: comparison.counts.invalid,
      duplicateCodes: comparison.counts.duplicates,
      otherVendor: comparison.counts.otherVendor || 0,
      matchBreakdown: comparison.counts.byKind || {},
      shopifyVariants: index.total || 0,
    },
    reviewMatches: [
      ...comparison.present.filter((product) => product.matchKind !== 'identity' && product.matchKind !== 'sku'),
      ...(comparison.otherVendor || []).map((product) => ({ ...product, otherVendor: true })),
    ].slice(0, 300).map(matchRow),
    missingProducts,
    warnings,
    durationMs: Date.now() - started,
  };
}

function validateExportIdentifiers(productIds) {
  if (!Array.isArray(productIds)) {
    const error = new Error('productIds must be an array.');
    error.statusCode = 400;
    throw error;
  }
  if (!productIds.length) {
    const error = new Error('Select at least one product to export.');
    error.statusCode = 400;
    throw error;
  }
  if (productIds.length > MAX_EXPORT_IDENTIFIERS) {
    const error = new Error(`Too many selected products. Maximum is ${MAX_EXPORT_IDENTIFIERS}. Export fewer products or raise MISSING_PRODUCTS_MAX_EXPORT_IDENTIFIERS for this environment.`);
    error.statusCode = 400;
    throw error;
  }

  return Array.from(
    new Set(
      productIds
        .filter((id) => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  );
}

function safeFilenamePart(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

export function buildExportFilename({ supplierKey, categoryName, date = new Date() }) {
  const day = date.toISOString().slice(0, 10);
  const category = safeFilenamePart(categoryName);
  return ['missing-products', supplierKey, category, day].filter(Boolean).join('-') + '.csv';
}

export async function exportMissingProductsCsv({
  supplierKey,
  categoryId,
  productIds,
  createClient = createShopifyClient,
  parsedFeed = null,
  categoryMapOverride = null,
  date = new Date(),
} = {}) {
  const requestedIds = validateExportIdentifiers(productIds);
  if (!requestedIds.length) {
    const error = new Error('Select at least one valid product to export.');
    error.statusCode = 400;
    throw error;
  }

  const started = Date.now();
  const { adapter, category, index, comparison, categoryMap } = await buildMissingContext({
    supplierKey,
    categoryId,
    createClient,
    parsedFeed,
    categoryMapOverride,
  });

  const requested = new Set(requestedIds);
  const duplicateSkuSet = new Set(comparison.duplicateSkus);
  const selectedMissing = comparison.missing.filter((product) => requested.has(productIdentifier(product)));
  const unknownIds = requestedIds.filter((id) => !selectedMissing.some((product) => productIdentifier(product) === id));

  const rows = [];
  const exportedProducts = [];
  const excluded = [];
  const seenSkus = new Set();

  for (const product of selectedMissing) {
    const id = productIdentifier(product);
    const sku = String(product.sku || '').trim();
    const transformed = transformProduct(product, {
      config: adapter.config,
      categoryMap,
      forcedCategory: category.name,
    });
    const firstRow = transformed.rows[0] || {};
    const summary = {
      sku: product.sku,
      title: firstRow.Title || product.title || '',
      type: firstRow.Type || '',
      price: transformed.price,
      images: product.images?.length || 0,
      mapped: transformed.mapped,
      warnings: transformed.warnings,
    };
    const validation = validateSummary(summary);
    const reasons = [];
    if (!validation.ok) reasons.push(...validation.errors);
    if (duplicateSkuSet.has(sku)) reasons.push('duplicate-supplier-sku');
    if (seenSkus.has(sku)) reasons.push('duplicate-selected-sku');

    if (reasons.length) {
      excluded.push({ id, sku, title: summary.title, reasons });
      continue;
    }

    seenSkus.add(sku);
    rows.push(...transformed.rows);
    exportedProducts.push({
      id,
      sku,
      title: summary.title,
      warnings: validation.warnings,
      imageCount: product.images?.length || 0,
      stock: product.stock == null ? '' : String(product.stock),
    });
  }

  for (const id of unknownIds) {
    excluded.push({ id, sku: '', title: '', reasons: ['not-missing-or-not-in-category'] });
  }

  if (!exportedProducts.length) {
    const error = new Error('No selected products are exportable.');
    error.statusCode = 400;
    error.details = { excluded };
    throw error;
  }

  const csv = rowsToCsv(rows, SHOPIFY_COLUMNS);
  const filename = buildExportFilename({ supplierKey, categoryName: category.name, date });
  const warningProducts = exportedProducts.filter((product) => product.warnings.length).length;
  const missingImages = exportedProducts.filter((product) => product.imageCount === 0).length;
  const zeroStock = exportedProducts.filter((product) => Number.parseFloat(String(product.stock).replace(',', '.')) <= 0).length;

  return {
    csv,
    filename,
    summary: {
      supplier: supplierKey,
      supplierName: adapter.config.name,
      category: { id: category.id, name: category.name },
      requested: requestedIds.length,
      selected: selectedMissing.length,
      exported: exportedProducts.length,
      excluded: excluded.length,
      warningProducts,
      blockedExcluded: excluded.filter((item) => item.reasons.some((reason) => ['missing-sku', 'missing-title', 'missing-price'].includes(reason))).length,
      duplicateExcluded: excluded.filter((item) => item.reasons.some((reason) => reason.includes('duplicate'))).length,
      missingImages,
      zeroStock,
      rows: rows.length,
      durationMs: Date.now() - started,
    },
    excluded,
  };
}


// ---------- Whole-supplier overview ----------

function hasStock(product) {
  const qty = Number.parseFloat(String(product.stock ?? '').replace(',', '.'));
  return Number.isFinite(qty) && qty > 0;
}

/**
 * READ-ONLY: compare every product of a supplier in one pass and group the
 * result by category, so the operator sees where new products are.
 */
export async function scanSupplierOverview({ supplierKey, createClient = createShopifyClient, parsedFeed = null } = {}) {
  assertSupportedSupplier(supplierKey);
  const started = Date.now();
  const adapter = getSupplier(supplierKey);
  const parsed = parsedFeed || (await readSupplierFeed(adapter));
  const canonical = parsed.products.map((product) => adapter.extractProduct(product));
  const index = await getVariantIndex({ createClient });
  const comparison = compareMissing(canonical, index, adapter);
  const labels = await loadCategoryLabels(adapter.config.categoryLabelsPath);
  const separator = adapter.config.pathSeparator || ' > ';

  const state = new Map();
  for (const p of comparison.present) state.set(p, 'present');
  for (const p of comparison.missing) state.set(p, 'missing');
  for (const p of comparison.otherVendor) state.set(p, 'otherVendor');
  for (const p of comparison.invalid) state.set(p, 'invalid');

  const rows = new Map();
  const ensure = (name) => {
    if (!rows.has(name)) rows.set(name, { name, total: 0, present: 0, missing: 0, missingInStock: 0, otherVendor: 0, invalid: 0 });
    return rows.get(name);
  };
  const all = [...comparison.present, ...comparison.missing, ...comparison.otherVendor, ...comparison.invalid];
  let blocked = 0;
  let missingInStock = 0;
  for (const product of all) {
    const status = state.get(product);
    if (status === 'missing') {
      if (!product.title || !normalizePrice(product.wholesalePrice)) blocked++;
      if (hasStock(product)) missingInStock++;
    }
    const names = new Set((product.categories || []).map((c) => c.text).filter(Boolean));
    for (const name of names) {
      const row = ensure(name);
      row.total++;
      row[status]++;
      if (status === 'missing' && hasStock(product)) row.missingInStock++;
    }
  }

  const known = new Set(parsed.categories.map((c) => c.id));
  const categories = Array.from(rows.values())
    .map((row) => {
      const enriched = enrichCategoryLabel({ id: makeCategoryId(row.name), name: row.name, productCount: row.total, level: '' }, labels, separator);
      return { ...row, id: enriched.id, displayName: enriched.displayName, originalName: enriched.originalName, parentPath: enriched.parentPath, scannable: known.has(enriched.id) };
    })
    .sort((a, b) => b.missing - a.missing || b.total - a.total || a.name.localeCompare(b.name));

  return {
    supplier: supplierKey,
    supplierName: adapter.config.name,
    feed: feedInfo(parsed),
    totals: {
      supplierProducts: comparison.counts.total,
      alreadyInShopify: comparison.counts.present,
      missing: comparison.counts.missing,
      missingInStock,
      blocked,
      invalid: comparison.counts.invalid,
      otherVendor: comparison.counts.otherVendor,
      matchBreakdown: comparison.counts.byKind,
      categoriesWithMissing: categories.filter((c) => c.missing > 0).length,
      categories: categories.length,
      shopifyVariants: index.total || 0,
    },
    categories,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
  };
}

// ---------- Reverse report: in Shopify, gone from the feed ----------

export const GONE_DRAFT_BATCH_MAX = 50;
// Safety: a feed that suddenly misses most of the store is a broken feed, not a catalog change.
const GONE_MAX_SHARE = 0.5;

async function loadVendorFeeds(vendor) {
  const keys = SUPPLIER_KEYS.filter((key) => getSupplier(key).config.vendor === vendor);
  return Promise.all(keys.map(async (key) => {
    const adapter = getSupplier(key);
    const feed = await loadSupplierFeed(adapter);
    return { key, adapter, feed, products: feed.products.map((node) => adapter.extractProduct(node)) };
  }));
}

export function classifyGoneProducts({ vendor, feeds, variants }) {
  const keys = new Set();
  const ids = new Map();
  for (const { key, adapter, products } of feeds) {
    const set = new Set();
    for (const product of products) {
      const { skus, barcodes } = adapter.matchKeys(product);
      for (const value of [...skus, ...barcodes]) keys.add(value);
      const id = adapter.identityId?.(product);
      if (id) set.add(id);
    }
    ids.set(key, set);
  }

  const byProduct = new Map();
  for (const v of variants) {
    if (v.vendor !== vendor) continue;
    const ownIds = Object.entries(v.identity || {}).filter(([key]) => ids.has(key));
    let gone;
    let reason;
    let suppliers = [];
    if (ownIds.length) {
      gone = !ownIds.some(([key, id]) => ids.get(key).has(id));
      reason = 'identity-gone';
      suppliers = ownIds.map(([key]) => key);
    } else if (!v.sku && !v.barcode) {
      gone = true;
      reason = 'no-identifiers';
    } else {
      gone = !(keys.has(v.sku) || keys.has(v.barcode));
      reason = 'no-feed-match';
    }
    const entry = byProduct.get(v.productId) || {
      productId: v.productId, title: v.productTitle, handle: v.productHandle, status: v.productStatus,
      variants: 0, goneVariants: 0, skus: [], reasons: new Set(), suppliers: new Set(),
    };
    entry.variants++;
    if (gone) {
      entry.goneVariants++;
      entry.reasons.add(reason);
      for (const key of suppliers) entry.suppliers.add(key);
      if (v.sku) entry.skus.push(v.sku);
    }
    byProduct.set(v.productId, entry);
  }

  const all = Array.from(byProduct.values());
  const products = all
    .filter((p) => p.variants > 0 && p.goneVariants === p.variants)
    .map((p) => ({ ...p, reasons: [...p.reasons], suppliers: [...p.suppliers] }))
    .sort((a, b) => (a.status === b.status ? a.title.localeCompare(b.title) : a.status === 'ACTIVE' ? -1 : 1));
  return { products, vendorProducts: all.length };
}

/** READ-ONLY: Shopify products of this supplier's vendor that no longer exist in any of the vendor's feeds. */
export async function findGoneFromFeed({ supplierKey, createClient = createShopifyClient, fresh = false } = {}) {
  assertSupportedSupplier(supplierKey);
  const vendor = getSupplier(supplierKey).config.vendor;
  const [feeds, index] = await Promise.all([loadVendorFeeds(vendor), getVariantIndex({ createClient, fresh })]);
  const { products, vendorProducts } = classifyGoneProducts({ vendor, feeds, variants: index.all || [] });
  const share = vendorProducts ? products.length / vendorProducts : 0;
  return {
    supplier: supplierKey,
    vendor,
    feedsChecked: feeds.map(({ adapter, feed }) => ({ key: adapter.config.key, name: adapter.config.name, productCount: feed.products.length, snapshotAt: feed.snapshotAt })),
    vendorProducts,
    active: products.filter((p) => p.status === 'ACTIVE').length,
    products,
    blocked: share > GONE_MAX_SHARE,
    blockedReason: share > GONE_MAX_SHARE
      ? `${Math.round(share * 100)}% от продуктите на ${vendor} не са във фийда. Фийдът вероятно е непълен — действията са блокирани.`
      : null,
    generatedAt: new Date().toISOString(),
  };
}

const PRODUCT_DRAFT_MUTATION = `mutation goneToDraft($product: ProductUpdateInput!) {
  productUpdate(product: $product) { product { id status } userErrors { field message } }
}`;

/** Sets ACTIVE products that are confirmed gone (re-checked against a fresh index) to DRAFT. */
export async function draftGoneProducts({ supplierKey, productIds, confirm, createClient = createShopifyClient } = {}) {
  assertSupportedSupplier(supplierKey);
  if (confirm !== true) throw Object.assign(new Error('Операцията изисква изрично потвърждение.'), { statusCode: 400 });
  if (!Array.isArray(productIds) || !productIds.length) throw Object.assign(new Error('Изберете продукти.'), { statusCode: 400 });
  if (productIds.length > GONE_DRAFT_BATCH_MAX) throw Object.assign(new Error(`Максимум ${GONE_DRAFT_BATCH_MAX} продукта на партида.`), { statusCode: 400 });

  invalidateVariantIndex();
  const report = await findGoneFromFeed({ supplierKey, createClient, fresh: true });
  if (report.blocked) throw Object.assign(new Error(report.blockedReason), { statusCode: 409 });
  const gone = new Map(report.products.map((p) => [p.productId, p]));
  const client = createClient();
  const results = [];
  for (const id of new Set(productIds)) {
    const product = gone.get(id);
    if (!product) { results.push({ productId: id, status: 'skipped', reason: 'no-longer-gone' }); continue; }
    if (product.status !== 'ACTIVE') { results.push({ productId: id, status: 'skipped', reason: 'not-active' }); continue; }
    try {
      const data = await client.gql(PRODUCT_DRAFT_MUTATION, { product: { id, status: 'DRAFT' } });
      const errors = data?.productUpdate?.userErrors || [];
      if (errors.length || data?.productUpdate?.product?.status !== 'DRAFT') {
        results.push({ productId: id, status: 'failed', reason: errors.map((e) => e.message).join('; ') || 'not-confirmed' });
      } else results.push({ productId: id, status: 'success', title: product.title });
    } catch (error) {
      results.push({ productId: id, status: 'failed', reason: error.message });
      break; // unknown transport outcome: stop the batch, operator re-runs the report
    }
  }
  invalidateVariantIndex();
  return { results, counts: {
    drafted: results.filter((r) => r.status === 'success').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    failed: results.filter((r) => r.status === 'failed').length,
  } };
}
