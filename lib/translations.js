/**
 * AI translations of product titles / descriptions into Bulgarian.
 *
 *   listUntranslated   READ-ONLY, from the catalog quality scan
 *   translateProducts  calls the model, returns proposals, writes nothing
 *   applyTranslations  confirmed write (title, description, SEO, optional publish);
 *                      skips a product whose title changed since the proposal
 *
 * Model access through OpenRouter (OPENROUTER_API_KEY, OPENROUTER_MODEL).
 */

import { createShopifyClient } from './shopify/client.js';
import { invalidateVariantIndex } from './shopify/variants.js';
import { cachedRows, isForeignText, isUntranslated, scanCatalog } from './quality.js';

export const TRANSLATE_BATCH_MAX = 5;
export const APPLY_BATCH_MAX = 25;
const DEFAULT_MODEL = 'anthropic/claude-sonnet-5.6';
const CYRILLIC = /[Ѐ-ӿ]/;
const GREEK = /[Ͱ-Ͽ]/;

export function translationStatus(env = process.env) {
  return { configured: Boolean(env.OPENROUTER_API_KEY), model: env.OPENROUTER_MODEL || DEFAULT_MODEL };
}

export async function listUntranslated({ fresh = false, status = 'all', vendor = '' } = {}) {
  const scan = await scanCatalog({ fresh });
  const rows = scan.rows
    .map((r) => ({ ...r, needsTitle: isUntranslated(r.title), needsDescription: isForeignText(r.description) }))
    .filter((r) => (r.needsTitle || r.needsDescription) && (status === 'all' || r.status === status) && (!vendor || r.vendor === vendor))
    .sort((a, b) => (a.status === 'DRAFT' ? 0 : 1) - (b.status === 'DRAFT' ? 0 : 1) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { generatedAt: scan.generatedAt, total: rows.length, drafts: rows.filter((r) => r.status === 'DRAFT').length, rows: rows.slice(0, 1500) };
}

export const SYSTEM_PROMPT = [
  'You are a professional e-commerce translator for the Bulgarian furniture store MebelCenter.',
  'Translate the product into natural, correct Bulgarian.',
  'Do NOT translate: SKUs, barcodes, model codes in descriptions, dimension patterns (90x190cm, 120x60x75), units (cm, mm, kg), material codes (MDF, PVC, LED, ABS, PP, PE, RAL).',
  'Remove supplier brand names "Megapap" and internal "HM" codes from the title.',
  'Keep the Greek letter Φ only when it is a diameter symbol inside a dimension (e.g. Φ62mm).',
  'Title: SEO-friendly, product type first (e.g. "Холна маса", "Офис стол", "Гардероб"), keep useful dimensions, max ~70 characters, no Greek or English words.',
  'Translate colors: white=бял, oak=дъб, walnut=орех, grey=сив, black=черен, natural=естествен.',
  'Description: keep every fact (sizes, materials, colors) and keep the HTML tags and structure. Do not invent features. If the source description is empty, return an empty string.',
  'seoTitle: under 70 characters. seoDescription: 140-160 characters, factual.',
  'Return only JSON: {"title":"...","descriptionHtml":"...","seoTitle":"...","seoDescription":"..."}',
].join('\n');

/** Pure: validate one model answer. Exported for tests. */
export function validateTranslation(raw, source) {
  let parsed = raw;
  if (typeof raw === 'string') {
    const text = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    parsed = JSON.parse(text);
  }
  const title = String(parsed?.title || '').trim();
  const descriptionHtml = String(parsed?.descriptionHtml || '').trim();
  const problems = [];
  if (!title) problems.push('празно заглавие');
  else if (!CYRILLIC.test(title)) problems.push('заглавието не е на български');
  if (GREEK.test(title.replace(/Φ\d/g, ''))) problems.push('гръцки символи в заглавието');
  if (title.length > 120) problems.push('твърде дълго заглавие');
  if (source.descriptionHtml && !descriptionHtml) problems.push('липсва описание');
  return {
    title,
    descriptionHtml,
    seoTitle: String(parsed?.seoTitle || '').trim().slice(0, 70),
    seoDescription: String(parsed?.seoDescription || '').trim().slice(0, 320),
    problems,
  };
}

async function callModel(product, env) {
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Mebelcenter Operations' },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL || DEFAULT_MODEL,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({ title: product.title, productType: product.productType, descriptionHtml: product.descriptionHtml }) },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `OpenRouter ${res.status}`);
  return { content: body.choices?.[0]?.message?.content || '', usage: body.usage || null };
}

const PRODUCTS_QUERY = `query translateSource($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Product { id title descriptionHtml productType vendor status } }
}`;

export async function translateProducts({ productIds, createClient = createShopifyClient, env = process.env } = {}) {
  if (!translationStatus(env).configured) throw Object.assign(new Error('Липсва OPENROUTER_API_KEY във Vercel.'), { statusCode: 412 });
  const ids = Array.from(new Set((productIds || []).filter((id) => /^gid:\/\/shopify\/Product\/\d+$/.test(id))));
  if (!ids.length) throw Object.assign(new Error('Изберете продукти.'), { statusCode: 400 });
  if (ids.length > TRANSLATE_BATCH_MAX) throw Object.assign(new Error(`Максимум ${TRANSLATE_BATCH_MAX} на партида.`), { statusCode: 400 });
  const d = await createClient().gqlWithRetry(PRODUCTS_QUERY, { ids }, 'translate-source');
  const products = (d.nodes || []).filter(Boolean);
  const results = await Promise.all(products.map(async (product) => {
    try {
      const { content, usage } = await callModel(product, env);
      const t = validateTranslation(content, product);
      return { productId: product.id, status: t.problems.length ? 'review' : 'ok', original: { title: product.title, descriptionHtml: product.descriptionHtml }, translation: t, productStatus: product.status, tokens: usage?.total_tokens ?? null };
    } catch (error) {
      return { productId: product.id, status: 'failed', original: { title: product.title, descriptionHtml: product.descriptionHtml }, error: error.message };
    }
  }));
  return { model: translationStatus(env).model, results };
}

const READ_TITLES = `query translateCheck($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title } } }`;
const UPDATE = `mutation translateApply($product: ProductUpdateInput!) {
  productUpdate(product: $product) { product { id title status } userErrors { field message } }
}`;

export async function applyTranslations({ items, publish = false, confirm, createClient = createShopifyClient } = {}) {
  if (confirm !== true) throw Object.assign(new Error('Записът изисква потвърждение.'), { statusCode: 400 });
  if (!Array.isArray(items) || !items.length) throw Object.assign(new Error('Няма преводи за запис.'), { statusCode: 400 });
  if (items.length > APPLY_BATCH_MAX) throw Object.assign(new Error(`Максимум ${APPLY_BATCH_MAX} на партида.`), { statusCode: 400 });
  const client = createClient();
  const valid = items.filter((i) => /^gid:\/\/shopify\/Product\/\d+$/.test(i?.productId) && typeof i.title === 'string' && i.title.trim());
  const live = await client.gqlWithRetry(READ_TITLES, { ids: valid.map((i) => i.productId) }, 'translate-check');
  const currentTitle = new Map((live.nodes || []).filter(Boolean).map((n) => [n.id, n.title]));
  const results = [];
  for (const item of valid) {
    if (item.expectedTitle != null && currentTitle.get(item.productId) !== item.expectedTitle) {
      results.push({ productId: item.productId, status: 'skipped', reason: 'Заглавието е сменено междувременно.' });
      continue;
    }
    const product = { id: item.productId, title: item.title.trim().slice(0, 255) };
    if (typeof item.descriptionHtml === 'string' && item.descriptionHtml.trim()) product.descriptionHtml = item.descriptionHtml;
    if (item.seoTitle || item.seoDescription) product.seo = { title: String(item.seoTitle || '').slice(0, 70), description: String(item.seoDescription || '').slice(0, 320) };
    if (publish) product.status = 'ACTIVE';
    try {
      const d = await client.gql(UPDATE, { product });
      const errors = d.productUpdate?.userErrors || [];
      if (errors.length) results.push({ productId: item.productId, status: 'failed', reason: errors.map((e) => e.message).join('; ') });
      else results.push({ productId: item.productId, status: 'success', before: currentTitle.get(item.productId), after: d.productUpdate.product.title, productStatus: d.productUpdate.product.status });
    } catch (error) {
      results.push({ productId: item.productId, status: 'failed', reason: error.message });
      break;
    }
  }
  // Keep the cached catalog scan current so the lists update without a rescan.
  const rows = cachedRows();
  if (rows) {
    for (const r of results.filter((x) => x.status === 'success')) {
      const row = rows.find((x) => x.id === r.productId);
      if (!row) continue;
      row.title = r.after;
      row.status = r.productStatus;
      row.issues = row.issues.filter((i) => i !== 'untranslated' && (r.productStatus !== 'ACTIVE' || i !== 'draft'));
    }
  }
  invalidateVariantIndex();
  return { results, counts: { ok: results.filter((r) => r.status === 'success').length, skipped: results.filter((r) => r.status === 'skipped').length, failed: results.filter((r) => r.status === 'failed').length } };
}
