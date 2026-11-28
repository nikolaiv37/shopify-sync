/**
 * Read-only missing-product comparison.
 *
 * For each supplier product, decide whether an equivalent variant already
 * exists in Shopify. Match priority:
 *   1. Inventory V2 identity registry (verified `supplier_identity` metafield)
 *   2. current supplier SKU   vs Shopify SKU      (same vendor)
 *   3. legacy supplier code   vs Shopify SKU      (same vendor; SKU not migrated yet)
 *   4. barcode                vs Shopify barcode  (same vendor)
 * A match that only exists under ANOTHER vendor is reported separately
 * ("otherVendor") so it is neither silently treated as present nor exported
 * as a duplicate.
 *
 * No mutations. Pure function over already-fetched data → fully testable.
 */

export const MATCH_KINDS = Object.freeze(['identity', 'sku', 'legacy-sku', 'barcode']);

function sameVendor(row, vendor) {
  // Fixtures and old indexes may lack vendor data; never reject on missing info.
  return !vendor || !row?.vendor || row.vendor === vendor;
}

/**
 * @param {object[]} products  canonical products (from adapter.extractProduct)
 * @param {{ bySku: Map, byBarcode: Map, byIdentity?: Map }} index  from fetchVariantIndex()
 * @param {{ matchKeys: Function, identityId?: Function, config?: { key: string, vendor?: string } }} adapter
 */
export function compareMissing(products, index, adapter) {
  const bySku = index.bySku || new Map();
  const byBarcode = index.byBarcode || new Map();
  const byIdentity = index.byIdentity || new Map();
  const vendor = adapter.config?.vendor || null;
  const supplierKey = adapter.config?.key || null;

  const missing = [];
  const present = [];
  const invalid = [];
  const otherVendor = [];

  const seenSku = new Map();
  const duplicateSkus = new Set();
  const byKind = Object.fromEntries(MATCH_KINDS.map((kind) => [kind, 0]));

  for (const product of products) {
    const { skus, barcodes } = adapter.matchKeys(product);

    if (!skus.length) {
      invalid.push({ ...product, reason: 'no-sku' });
      continue;
    }

    const primary = skus[0];
    seenSku.set(primary, (seenSku.get(primary) || 0) + 1);
    if (seenSku.get(primary) > 1) duplicateSkus.add(primary);

    let match = null;
    let foreign = null;

    const identityId = supplierKey && typeof adapter.identityId === 'function' ? adapter.identityId(product) : null;
    if (identityId) {
      const rows = byIdentity.get(`${supplierKey}:${identityId}`) || [];
      if (rows.length) match = { kind: 'identity', value: identityId, variant: rows[0] };
    }

    if (!match) {
      for (const [i, sku] of skus.entries()) {
        const rows = bySku.get(sku) || [];
        const own = rows.find((row) => sameVendor(row, vendor));
        if (own) {
          match = { kind: i === 0 ? 'sku' : 'legacy-sku', value: sku, variant: own };
          break;
        }
        if (rows.length && !foreign) foreign = { kind: i === 0 ? 'sku' : 'legacy-sku', value: sku, variant: rows[0] };
      }
    }

    if (!match) {
      for (const code of barcodes) {
        const rows = byBarcode.get(code) || [];
        const own = rows.find((row) => sameVendor(row, vendor));
        if (own) {
          match = { kind: 'barcode', value: code, variant: own };
          break;
        }
        if (rows.length && !foreign) foreign = { kind: 'barcode', value: code, variant: rows[0] };
      }
    }

    if (match) {
      byKind[match.kind]++;
      const prefix = match.kind === 'barcode' ? 'barcode' : match.kind === 'identity' ? 'identity' : 'sku';
      present.push({ ...product, matchKind: match.kind, matchReason: `${prefix}:${match.value}`, matchedVariant: match.variant });
    } else if (foreign) {
      otherVendor.push({ ...product, matchKind: foreign.kind, matchReason: `${foreign.kind}:${foreign.value}`, matchedVariant: foreign.variant });
    } else {
      missing.push(product);
    }
  }

  return {
    missing,
    present,
    invalid,
    otherVendor,
    duplicateSkus: Array.from(duplicateSkus),
    counts: {
      total: products.length,
      missing: missing.length,
      present: present.length,
      invalid: invalid.length,
      otherVendor: otherVendor.length,
      duplicates: duplicateSkus.size,
      byKind,
    },
  };
}
