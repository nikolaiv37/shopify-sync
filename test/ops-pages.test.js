import test from 'node:test';
import assert from 'node:assert/strict';
import { createJournal, normalizeEntry } from '../lib/journal.js';
import { DEFAULT_SETTINGS, buildEmail, normalizeSettings, planSteps, runProblems } from '../lib/automation.js';
import { classifyPriceSignals } from '../lib/price-signals.js';
import { isUntranslated, productIssues, summarizeQuality } from '../lib/quality.js';
import { validateTranslation } from '../lib/translations.js';
import { mailStatus } from '../lib/notify/mailer.js';

function memoryStore() {
  const data = new Map();
  return {
    data,
    async get(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
    async set(key, value) { data.set(key, structuredClone(value)); },
    async setMany(entries) { for (const [k, v] of entries) data.set(k, structuredClone(v)); },
    async remove(keys) { for (const k of keys) data.delete(k); },
    async list(prefix) { return [...data.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })).sort((a, b) => b.key.localeCompare(a.key)); },
  };
}

test('journal entries are sanitized and invalid types rejected', () => {
  const e = normalizeEntry({ type: 'prices', title: '  Сменени 3 цени ', supplier: 'evil', counts: { ok: '3', failed: -2 }, link: 'https://evil.example', examples: Array(20).fill({ label: 'x', after: '1' }) });
  assert.equal(e.title, 'Сменени 3 цени');
  assert.equal(e.supplier, null);
  assert.deepEqual(e.counts, { ok: 3, skipped: 0, failed: 0 });
  assert.equal(e.link, null);
  assert.equal(e.examples.length, 8);
  assert.throws(() => normalizeEntry({ type: 'drop-table', title: 'x' }), /Непознат/);
});

test('journal keeps a chunked undo payload and merges inventory runs, newest first', async () => {
  const store = memoryStore();
  const inventoryStore = { history: async () => [{ runId: 'r1', operation: 'inventory', supplier: 'megapap', status: 'complete', startedAt: '2020-01-01T00:00:00Z', finishedAt: '2020-01-01T00:01:00Z', totals: { updated: 5, skipped: 0, errors: 0 } }] };
  const journal = createJournal({ store, inventoryStore });
  const items = Array.from({ length: 600 }, (_, i) => ({ variantId: `v${i}`, sku: `S${i}` }));
  const added = await journal.add({ type: 'prices', supplier: 'megapap', title: 'Сменени 600 цени' }, { undo: { kind: 'prices', supplierKey: 'megapap', items } });
  assert.equal(added.undo.chunks, 3);
  const entry = await journal.get(added.id);
  assert.equal((await journal.undoItems(added.id, entry)).length, 600);
  await journal.markUndone(added.id, entry, { ok: 600, skipped: 0, failed: 0 });
  assert.equal((await journal.get(added.id)).undo.status, 'done');
  const list = await journal.list();
  assert.equal(list[0].id, added.id);
  assert.equal(list[1].type, 'inventory');
  assert.equal(list[1].counts.ok, 5);
});

test('automation settings validate recipients and clamp numbers', () => {
  const s = normalizeSettings({ enabled: true, mode: 'weird', inventory: { maxChangePct: 500, suppliers: { megapap: true } }, recipients: [{ email: 'A@Mebelcenter.bg', name: ' Ани ' }, { email: 'a@mebelcenter.bg' }] });
  assert.equal(s.mode, 'apply');
  assert.equal(s.inventory.maxChangePct, 100);
  assert.deepEqual(s.inventory.suppliers, { megapap: true, b2bmarkt: false, symetron: false });
  assert.deepEqual(s.recipients, [{ email: 'a@mebelcenter.bg', name: 'Ани', daily: true, problems: true }]);
  assert.throws(() => normalizeSettings({ recipients: [{ email: 'not-an-email' }] }), /Невалиден имейл/);
});

test('automation plans only the enabled steps', () => {
  assert.deepEqual(planSteps(DEFAULT_SETTINGS), ['inventory:megapap', 'inventory:b2bmarkt', 'inventory:symetron', 'health', 'insights', 'email']);
  const s = normalizeSettings({ inventory: { suppliers: { b2bmarkt: true } }, reports: { priceSignals: false, quality: false } });
  assert.deepEqual(planSteps(s), ['inventory:b2bmarkt', 'health', 'email']);
  assert.deepEqual(planSteps(s, { healthOnly: true }), ['health']);
});

test('automation problems and email reflect held, blocked and loss results', () => {
  const run = {
    startedAt: '2026-11-28T04:00:00Z', mode: 'apply', appUrl: 'https://ops.example',
    results: {
      'inventory:megapap': { status: 'ok', updated: 120 },
      'inventory:b2bmarkt': { status: 'held', changes: 3138, changePercent: 48.6 },
      'inventory:symetron': { status: 'blocked', reason: 'фийдът изглежда непълен' },
      insights: { prices: [{ supplier: 'megapap', loss: 3, low: 1, underpriced: 700, avgMargin: 31.2 }] },
    },
  };
  const problems = runProblems(run);
  assert.equal(problems.length, 3);
  const email = buildEmail(run, problems);
  assert.match(email.subject, /Внимание: 3 проблема/);
  assert.match(email.html, /120 обновени/);
  assert.match(email.html, /https:\/\/ops\.example\/dashboard/);
  assert.doesNotMatch(email.html, /<script/);
});

test('price signals find loss, low margin and drift against the dominant rule', () => {
  const products = [
    { sku: 'A', title: 'A', wholesale: 10, category: 'Маси' },
    { sku: 'B', title: 'B', wholesale: 10, category: 'Маси' },
    { sku: 'C', title: 'C', wholesale: 10, category: 'Столове' },
    { sku: 'D', title: 'D', wholesale: 20, category: 'Столове' },
    { sku: 'E', title: 'E', wholesale: 10, category: 'Столове' },
  ];
  const row = (price, compareAt = null) => [{ variantId: `v${price}`, productId: 'p', vendor: 'Mebelcenter', productTitle: 't', currentPrice: String(price), currentCompareAt: compareAt == null ? null : String(compareAt) }];
  const bySku = new Map([['A', row(15)], ['B', row(15)], ['C', row(15, 14)], ['D', row(25)], ['E', row(9)]]);
  const r = classifyPriceSignals({ products, bySku, vendor: 'Mebelcenter', minMultiplier: 1.3 });
  assert.equal(r.rule.selling, 1.5);
  const flags = Object.fromEntries(r.signals.map((s) => [s.sku, s.flags]));
  assert.deepEqual(flags.E, ['loss', 'underpriced']);
  assert.deepEqual(flags.D, ['low', 'underpriced']);
  assert.deepEqual(flags.C, ['compare-issue']);
  assert.equal(r.signals[0].sku, 'E', 'losses first');
  assert.equal(r.categories.length, 2);
});

test('catalog quality flags issues and scores only active products', () => {
  const base = { id: 'gid://shopify/Product/1', handle: 'h', vendor: 'Europe', tags: ['x'], totalInventory: 3, mediaCount: { count: 2 }, priceRangeV2: { minVariantPrice: { amount: '10' } }, compareAtPriceRange: { minVariantCompareAtPrice: { amount: '0' } }, productType: 'Маса', status: 'ACTIVE' };
  const good = productIssues({ ...base, title: 'Холна маса Bonn', description: 'Дълго описание '.repeat(10) });
  const bad = productIssues({ ...base, title: 'Τραπεζάκι Bonn', description: '', mediaCount: { count: 0 }, totalInventory: 0, compareAtPriceRange: { minVariantCompareAtPrice: { amount: '9' } } });
  const draft = productIssues({ ...base, title: 'Coffee table', status: 'DRAFT', description: 'short' });
  assert.deepEqual(good.issues, []);
  assert.deepEqual(bad.issues.sort(), ['compare-issue', 'no-description', 'no-image', 'out-of-stock', 'untranslated'].sort());
  assert.ok(draft.issues.includes('draft') && draft.issues.includes('short-description'));
  const s = summarizeQuality([good, bad, draft]);
  assert.equal(s.active, 2);
  assert.equal(s.score, 50);
  assert.equal(s.counts.untranslated, 2);
  assert.equal(s.activeCounts.untranslated, 1);
  assert.equal(isUntranslated('Маса 90x60 MDF'), false);
  assert.equal(isUntranslated('Тежка основа за чадър 25 кг (Φ52mm)'), false);
  assert.equal(isUntranslated('Glob Μegapap mirror Φ38'), true);
});

test('translation answers are validated before anyone can save them', () => {
  const ok = validateTranslation('```json\n{"title":"Холна маса Colia, дъб","descriptionHtml":"<p>Текст</p>","seoTitle":"t","seoDescription":"d"}\n```', { descriptionHtml: '<p>x</p>' });
  assert.deepEqual(ok.problems, []);
  const bad = validateTranslation({ title: 'Coffee table', descriptionHtml: '' }, { descriptionHtml: '<p>x</p>' });
  assert.ok(bad.problems.includes('заглавието не е на български'));
  assert.ok(bad.problems.includes('липсва описание'));
  assert.ok(validateTranslation({ title: 'Маса Τραπέζι' }, {}).problems.includes('гръцки символи в заглавието'));
  assert.deepEqual(validateTranslation({ title: 'Основа за чадър Φ62mm' }, {}).problems, []);
});

test('mail provider is picked from the environment', () => {
  assert.equal(mailStatus({}).configured, false);
  assert.equal(mailStatus({ SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'a@b.bg', SMTP_PASS: 'x' }).label, 'Gmail');
  assert.equal(mailStatus({ RESEND_API_KEY: 're_x', MAIL_FROM: 'Ops <ops@mebelcenter.bg>' }).from, 'Ops <ops@mebelcenter.bg>');
});
