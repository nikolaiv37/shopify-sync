/**
 * Symetron supplier adapter.
 *
 * Symetron is a brand distributed through the B2BMarkt platform via its own
 * dedicated feed. The XML schema is IDENTICAL to the main B2BMarkt feed, so this
 * adapter reuses the shared B2BMarkt-platform parser (../b2bmarkt/format.js) and
 * only differs in config (feed source, key/name, category labels).
 *
 * Feed language: English (lang=2) — verified structurally complete (titles,
 * descriptions, categories, prices, stock, weight, images all present with the
 * same coverage as Greek), and easier for the operator to inspect. Text is
 * passed through untranslated. Approved Shopify SKU identifier: <ItemCode>.
 *
 * PRICING: × 3.1, the locked business rule in lib/pricing/pricing-config.js
 * (same wholesale <ZoneFourUnitPrice> field as the main B2BMarkt feed).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as format from '../b2bmarkt/format.js';
import { getMultiplier } from '../../pricing/pricing-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const config = {
  key: 'symetron',
  name: 'Symetron',
  vendor: 'Europe', // distributed through B2BMarkt (same 'Europe' distributor grouping)
  sourceLang: 'en', // English feed (lang=2) — passed through untranslated
  productTag: 'Product',
  priceMultiplier: getMultiplier('symetron'), // canonical (× 3.1, confirmed) — see lib/pricing/pricing-config.js
  stripHmCodes: true,
  defaultXml: path.join(REPO_ROOT, 'symetron_en.xml'),
  categoryMapPath: path.join(REPO_ROOT, 'config', 'symetron-category-map.json'),
  categoryLabelsPath: path.join(REPO_ROOT, 'config', 'symetron-category-labels.json'),
  pathSeparator: ' > ',
  // English feed preferred for the operator; Greek feed has the same schema.
  feedUrlEnv: ['B2BMARKT_SYMETRON_EN_URL', 'B2BMARKT_SYMETRON_URL'],
};

/** Parse the catalog XML string into raw product nodes. */
export function parseProducts(xmlText) {
  return format.parseProducts(xmlText, config.productTag);
}

export const listCategories = format.listCategories;
export const matchesCategory = format.matchesCategory;

/** Extract a canonical product object used by compare/transform. */
export function extractProduct(node) {
  return format.extractProduct(node, config.key);
}

export const matchKeys = format.matchKeys;
export const identityId = format.identityId;
