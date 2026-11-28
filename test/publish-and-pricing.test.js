import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductSetInput } from '../lib/missing-products/publish.js';
import { transformProduct } from '../lib/missing-products/transform.js';
import { summarizeCurrentPricing } from '../lib/prices/dashboard.js';

const config = { key: 'megapap', vendor: 'Mebelcenter', priceMultiplier: 2.5 };
const product = {
  supplier: 'megapap', sku: 'MP-1', title: 'Chair', description: '<p>Nice</p>', wholesalePrice: '40', retailPrice: '120',
  stock: '7', barcode: '5200000000001', weightKg: '2.5', images: ['https://x/a.jpg', 'https://x/b.jpg'], categories: [{ text: 'Chairs' }],
};

test('buildProductSetInput creates a draft product with price, cost, stock, weight and images', () => {
  const transformed = transformProduct(product, { config, categoryMap: {}, forcedCategory: 'Chairs' });
  const input = buildProductSetInput(product, transformed, { locationId: 'gid://shopify/Location/1' });
  assert.equal(input.status, 'DRAFT');
  assert.equal(input.vendor, 'Mebelcenter');
  assert.equal(input.files.length, 2);
  const v = input.variants[0];
  assert.equal(v.sku, 'MP-1');
  assert.equal(v.price, '100.00');
  assert.equal(v.compareAtPrice, '120.00');
  assert.equal(v.inventoryItem.cost, '40.00');
  assert.deepEqual(v.inventoryItem.measurement, { weight: { value: 2500, unit: 'GRAMS' } });
  assert.deepEqual(v.inventoryQuantities, [{ locationId: 'gid://shopify/Location/1', name: 'available', quantity: 7 }]);
});

test('buildProductSetInput drops a compare-at price that is not above the price, and honours ACTIVE', () => {
  const cheap = { ...product, retailPrice: '90' };
  const transformed = transformProduct(cheap, { config, categoryMap: {}, forcedCategory: 'Chairs' });
  const input = buildProductSetInput(cheap, transformed, { status: 'ACTIVE' });
  assert.equal(input.status, 'ACTIVE');
  assert.equal(input.variants[0].compareAtPrice, undefined);
  assert.equal(input.variants[0].inventoryQuantities, undefined, 'no location → no quantity');
});

test('summarizeCurrentPricing finds the dominant selling, compare-at and discount pattern', () => {
  const feedIndex = { duplicateSkus: new Set(), bySku: new Map([['A', { wholesale: 10 }], ['B', { wholesale: 20 }], ['C', { wholesale: 10 }], ['D', { wholesale: 10 }]]) };
  const row = (price, cmp, vendor = 'Mebelcenter') => [{ currentPrice: String(price), currentCompareAt: cmp == null ? null : String(cmp), vendor }];
  const shop = new Map([['A', row(15, 17)], ['B', row(30, 34)], ['C', row(25, null)], ['D', row(15, 17, 'Europe')]]);
  const res = summarizeCurrentPricing(feedIndex, shop, 'Mebelcenter');
  assert.equal(res.matched, 3);
  assert.equal(res.withCompare, 2);
  assert.equal(res.selling[0].value, 1.5);
  assert.equal(res.selling[0].count, 2);
  assert.equal(res.compare[0].value, 1.7);
  assert.equal(res.discount[0].value, 12);
});
