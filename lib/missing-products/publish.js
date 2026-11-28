/**
 * Direct upload of missing supplier products to Shopify.
 *
 * Same selection and validation as the CSV export (transformProduct +
 * validateSummary), but instead of a file it creates each product through the
 * `productSet` mutation:
 *   - status DRAFT by default (ACTIVE only when the operator asks for it)
 *   - one default variant: SKU, barcode, price, compare-at, cost, weight
 *   - stock at the inventory location, images from the feed URLs
 *
 * Safety:
 *   - explicit `confirm: true`, small batches (PUBLISH_BATCH_MAX)
 *   - the product must still be "missing" against the variant index
 *   - a live SKU lookup right before each create (no duplicates even if the
 *     cached index is a few minutes old)
 *   - a handle that already exists is skipped, never overwritten
 */

import { createShopifyClient } from '../shopify/client.js';
import { rememberCreatedVariants } from '../shopify/variants.js';
import { createInventoryStore } from '../inventory/shopify.js';
import { buildMissingContext, productIdentifier } from './dashboard.js';
import { transformProduct } from './transform.js';
import { validateSummary } from './validate.js';

export const PUBLISH_BATCH_MAX = 10;

const PRODUCT_SET = `mutation publishMissingProduct($input: ProductSetInput!) {
  productSet(input: $input, synchronous: true) {
    product { id handle title status variants(first: 1) { nodes { id sku barcode } } }
    userErrors { field message code }
  }
}`;

const LIVE_CHECK = `query publishLiveCheck($sku: String!, $handle: String!) {
  productVariants(first: 1, query: $sku) { nodes { id sku product { id title } } }
  productByIdentifier(identifier: { handle: $handle }) { id title }
}`;

function money(value) {
  const n = Number.parseFloat(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : null;
}

/**
 * Pure: canonical product + its transform result → ProductSetInput.
 * Exported for tests.
 */
export function buildProductSetInput(product, transformed, { locationId = null, status = 'DRAFT' } = {}) {
  const first = transformed.rows[0] || {};
  const images = Array.isArray(product.images) ? product.images.filter(Boolean).slice(0, 20) : [];
  const grams = Number.parseInt(first['Variant Weight'] || '', 10);
  const qty = Number.parseInt(first['Variant Inventory Qty'] || '0', 10) || 0;
  const cost = money(product.wholesalePrice);
  const compareAt = money(first['Variant Compare At Price']);
  const price = money(first['Variant Price']);

  const inventoryItem = { tracked: true, requiresShipping: true };
  if (cost) inventoryItem.cost = cost;
  if (Number.isFinite(grams) && grams > 0) inventoryItem.measurement = { weight: { value: grams, unit: 'GRAMS' } };

  const variant = {
    optionValues: [{ optionName: 'Title', name: 'Default Title' }],
    sku: first['Variant SKU'] || String(product.sku || ''),
    price,
    inventoryPolicy: 'DENY',
    taxable: true,
    inventoryItem,
  };
  if (first['Variant Barcode']) variant.barcode = first['Variant Barcode'];
  // A compare-at price only makes sense above the selling price.
  if (compareAt && price && Number(compareAt) > Number(price)) variant.compareAtPrice = compareAt;
  if (locationId) variant.inventoryQuantities = [{ locationId, name: 'available', quantity: Math.max(0, qty) }];

  return {
    title: first.Title,
    handle: first.Handle,
    descriptionHtml: first['Body (HTML)'] || '',
    vendor: first.Vendor,
    productType: first.Type || '',
    tags: first.Tags ? first.Tags.split(',').map((t) => t.trim()).filter(Boolean) : [],
    status: status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT',
    productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }],
    files: images.map((src) => ({ originalSource: src, contentType: 'IMAGE', alt: first.Title || '' })),
    variants: [variant],
  };
}

function adminUrl(storeDomain, productId) {
  const id = String(productId || '').split('/').pop();
  const shop = String(storeDomain || '').replace(/\.myshopify\.com$/, '');
  return id && shop ? `https://admin.shopify.com/store/${shop}/products/${id}` : null;
}

export async function publishMissingProducts({
  supplierKey,
  categoryId,
  productIds,
  confirm,
  status = 'DRAFT',
  createClient = createShopifyClient,
  store = null,
} = {}) {
  if (confirm !== true) throw Object.assign(new Error('Качването изисква изрично потвърждение.'), { statusCode: 400 });
  if (!Array.isArray(productIds) || !productIds.length) throw Object.assign(new Error('Изберете продукти за качване.'), { statusCode: 400 });
  const ids = Array.from(new Set(productIds.filter((id) => typeof id === 'string' && id)));
  if (ids.length > PUBLISH_BATCH_MAX) throw Object.assign(new Error(`Максимум ${PUBLISH_BATCH_MAX} продукта на партида.`), { statusCode: 400 });
  if (!['DRAFT', 'ACTIVE'].includes(status)) throw Object.assign(new Error('Невалиден статус.'), { statusCode: 400 });

  const { adapter, category, comparison, categoryMap } = await buildMissingContext({ supplierKey, categoryId, createClient });
  const client = createClient();
  let locationId = null;
  try { locationId = (await (store || createInventoryStore()).location()).id; } catch { locationId = null; }

  const missing = new Map(comparison.missing.map((p) => [productIdentifier(p), p]));
  const duplicates = new Set(comparison.duplicateSkus);
  const results = [];
  const created = [];

  for (const id of ids) {
    const product = missing.get(id);
    if (!product) { results.push({ id, status: 'skipped', reason: 'already-in-shopify' }); continue; }
    const sku = String(product.sku || '').trim();
    if (duplicates.has(sku)) { results.push({ id, sku, status: 'skipped', reason: 'duplicate-supplier-sku' }); continue; }

    const transformed = transformProduct(product, { config: adapter.config, categoryMap, forcedCategory: category.name });
    const first = transformed.rows[0] || {};
    const validation = validateSummary({
      sku: product.sku, title: first.Title || '', type: first.Type || '', price: transformed.price,
      images: product.images?.length || 0, mapped: transformed.mapped, warnings: transformed.warnings,
    });
    if (!validation.ok) { results.push({ id, sku, title: first.Title, status: 'skipped', reason: validation.errors[0] || 'invalid' }); continue; }

    try {
      const live = await client.gql(LIVE_CHECK, { sku: `sku:"${sku.replaceAll('"', '')}"`, handle: first.Handle });
      const existing = (live.productVariants?.nodes || []).find((v) => String(v.sku || '').trim() === sku);
      if (existing) { results.push({ id, sku, title: first.Title, status: 'skipped', reason: 'sku-exists', productId: existing.product?.id }); continue; }
      if (live.productByIdentifier?.id) { results.push({ id, sku, title: first.Title, status: 'skipped', reason: 'handle-exists', productId: live.productByIdentifier.id }); continue; }

      const input = buildProductSetInput(product, transformed, { locationId, status });
      const data = await client.gql(PRODUCT_SET, { input });
      const errors = data?.productSet?.userErrors || [];
      const made = data?.productSet?.product;
      if (errors.length || !made?.id) {
        results.push({ id, sku, title: first.Title, status: 'failed', reason: errors.map((e) => e.message).join('; ') || 'not-confirmed' });
        continue;
      }
      const variant = made.variants?.nodes?.[0];
      created.push({
        variantId: variant?.id || null, productId: made.id, vendor: input.vendor, productTitle: made.title,
        productStatus: made.status, productHandle: made.handle, sku: variant?.sku || sku, barcode: variant?.barcode || '',
        currentPrice: input.variants[0].price, currentCompareAt: input.variants[0].compareAtPrice || null, identity: null,
      });
      results.push({ id, sku, title: made.title, status: 'created', productId: made.id, handle: made.handle, productStatus: made.status, adminUrl: adminUrl(client.storeDomain, made.id), images: input.files.length });
    } catch (error) {
      results.push({ id, sku, title: first.Title, status: 'failed', reason: error.message });
      break; // unknown transport outcome: stop; the next scan shows what exists
    }
  }

  await rememberCreatedVariants(created);
  return {
    results,
    location: locationId,
    counts: {
      created: results.filter((r) => r.status === 'created').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
    },
  };
}

