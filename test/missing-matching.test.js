import test from 'node:test';
import assert from 'node:assert/strict';
import { compareMissing } from '../lib/missing-products/compare.js';
import { classifyGoneProducts } from '../lib/missing-products/dashboard.js';
import { feedHealthIssues } from '../lib/inventory/feeds.js';
import * as megapap from '../lib/suppliers/megapap/adapter.js';
import * as b2bmarkt from '../lib/suppliers/b2bmarkt/adapter.js';

const row = (props) => ({ variantId: `v-${props.sku || props.barcode || 'x'}`, productId: 'p', vendor: 'Mebelcenter', ...props });
const map = (entries) => new Map(entries.map(([key, value]) => [key, [value]]));

test('match priority: identity, then new SKU, then legacy SKU, then barcode', () => {
  const products = [
    { supplier: 'megapap', sku: 'NEW-1', supplierSku: 'OLD-1', ean: null },
    { supplier: 'megapap', sku: 'NEW-2', supplierSku: 'OLD-2', ean: null },
    { supplier: 'megapap', sku: 'NEW-3', supplierSku: 'OLD-3', ean: null },
    { supplier: 'megapap', sku: 'NEW-4', supplierSku: 'OLD-4', ean: '5200000000001' },
    { supplier: 'megapap', sku: 'NEW-5', supplierSku: 'OLD-5', ean: null },
  ];
  const index = {
    byIdentity: map([['megapap:OLD-1', row({ sku: 'whatever' })]]),
    bySku: map([['NEW-2', row({ sku: 'NEW-2' })], ['OLD-3', row({ sku: 'OLD-3' })]]),
    byBarcode: map([['5200000000001', row({ barcode: '5200000000001' })]]),
  };
  const res = compareMissing(products, index, megapap);
  const kinds = Object.fromEntries(res.present.map((p) => [p.sku, p.matchKind]));
  assert.deepEqual(kinds, { 'NEW-1': 'identity', 'NEW-2': 'sku', 'NEW-3': 'legacy-sku', 'NEW-4': 'barcode' });
  assert.deepEqual(res.missing.map((p) => p.sku), ['NEW-5']);
  assert.deepEqual(res.counts.byKind, { identity: 1, sku: 1, 'legacy-sku': 1, barcode: 1 });
});

test('a code that only exists under another vendor is reported for review, not as present or missing', () => {
  const products = [{ supplier: 'megapap', sku: 'SHARED', supplierSku: null, ean: null }];
  const index = { bySku: map([['SHARED', row({ sku: 'SHARED', vendor: 'Europe' })]]), byBarcode: new Map() };
  const res = compareMissing(products, index, megapap);
  assert.equal(res.counts.present, 0);
  assert.equal(res.counts.missing, 0);
  assert.equal(res.counts.otherVendor, 1);
  assert.equal(res.otherVendor[0].matchKind, 'sku');
});

test('same-vendor match wins over another vendor with the same SKU', () => {
  const products = [{ supplier: 'megapap', sku: 'S1', supplierSku: null, ean: null }];
  const index = { bySku: new Map([['S1', [row({ sku: 'S1', vendor: 'Europe' }), row({ sku: 'S1', variantId: 'own' })]]]), byBarcode: new Map() };
  const res = compareMissing(products, index, megapap);
  assert.equal(res.present[0].matchedVariant.variantId, 'own');
});

test('classifyGoneProducts flags products whose every variant is gone from all vendor feeds', () => {
  const feeds = [{ key: 'b2bmarkt', adapter: b2bmarkt, products: [{ sku: 'IC-1', productCode: 'PC-1', identificationCode: null, barcode: null }] }];
  const base = { vendor: 'Europe', productStatus: 'ACTIVE', barcode: '' };
  const variants = [
    { ...base, productId: 'alive-sku', productTitle: 'A', sku: 'IC-1', identity: null },
    { ...base, productId: 'alive-id', productTitle: 'B', sku: 'renamed', identity: { b2bmarkt: 'PC-1' } },
    { ...base, productId: 'gone-id', productTitle: 'C', sku: 'IC-1', identity: { b2bmarkt: 'PC-404' } },
    { ...base, productId: 'gone-sku', productTitle: 'D', sku: 'IC-404', identity: null },
    { ...base, productId: 'mixed', productTitle: 'E', sku: 'IC-404', identity: null },
    { ...base, productId: 'mixed', productTitle: 'E', sku: 'IC-1', identity: null },
    { ...base, productId: 'other-vendor', productTitle: 'F', sku: 'IC-404', vendor: 'Mebelcenter', identity: null },
  ];
  const { products, vendorProducts } = classifyGoneProducts({ vendor: 'Europe', feeds, variants });
  assert.equal(vendorProducts, 5);
  assert.deepEqual(products.map((p) => p.productId).sort(), ['gone-id', 'gone-sku']);
  assert.deepEqual(products.find((p) => p.productId === 'gone-id').reasons, ['identity-gone']);
});

test('feedHealthIssues blocks a truncated feed and a feed that is suddenly all zeros', () => {
  const records = (n, zero) => Array.from({ length: n }, (_, i) => ({ quantity: i < zero ? 0 : 5 }));
  assert.equal(feedHealthIssues('X', records(1000, 100), { productCount: 1000, zeroShare: 0.1 }).issues.length, 0);
  assert.equal(feedHealthIssues('X', records(500, 50), { productCount: 1000, zeroShare: 0.1 }).issues.length, 1);
  assert.equal(feedHealthIssues('X', records(1000, 950), { productCount: 1000, zeroShare: 0.2 }).issues.length, 1);
  assert.equal(feedHealthIssues('X', records(1000, 950), { productCount: 1000, zeroShare: 0.93 }).issues.length, 0, 'already mostly zero yesterday');
  assert.equal(feedHealthIssues('X', records(1000, 950), null).issues.length, 1, 'no baseline still blocks an all-zero feed');
});
