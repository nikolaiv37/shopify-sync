/**
 * Journal: one timeline of every operation done through the dashboard or by
 * automation. Entries are small JSON metafields (see lib/ops/store.js); the
 * inventory runs already journaled by Inventory V2 are merged in on read.
 *
 * Price changes keep an undo payload (old/new prices per variant) in chunks,
 * so "Върни" works from the journal for any size of change.
 */

import crypto from 'node:crypto';
import { createOpsStore } from './ops/store.js';
import { createInventoryStore } from './inventory/shopify.js';

export const JOURNAL_TYPES = Object.freeze(['inventory', 'prices', 'prices-undo', 'sku', 'upload', 'hide', 'publish', 'translate', 'automation', 'settings', 'mapping']);
const MAX_ENTRIES = 400;
const UNDO_CHUNK = 250;
const SUPPLIER_KEYS = new Set(['megapap', 'b2bmarkt', 'symetron']);

const clip = (value, max) => (value == null ? '' : String(value).slice(0, max));
const count = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))) : 0);

/** Pure: sanitize an entry coming from the browser or a server task. */
export function normalizeEntry(input, now = new Date()) {
  if (!input || typeof input !== 'object') throw Object.assign(new Error('Невалиден запис.'), { statusCode: 400 });
  if (!JOURNAL_TYPES.includes(input.type)) throw Object.assign(new Error('Непознат вид операция.'), { statusCode: 400 });
  const title = clip(input.title, 160).trim();
  if (!title) throw Object.assign(new Error('Липсва заглавие.'), { statusCode: 400 });
  return {
    type: input.type,
    at: now.toISOString(),
    title,
    detail: clip(input.detail, 400),
    supplier: SUPPLIER_KEYS.has(input.supplier) ? input.supplier : null,
    source: input.source === 'automation' ? 'automation' : 'dashboard',
    counts: { ok: count(input.counts?.ok), skipped: count(input.counts?.skipped), failed: count(input.counts?.failed) },
    examples: Array.isArray(input.examples)
      ? input.examples.slice(0, 8).map((e) => ({ label: clip(e?.label, 120), before: clip(e?.before, 60), after: clip(e?.after, 60) }))
      : [],
    link: typeof input.link === 'string' && /^\/[a-z-]*(\?[\w=&-]*)?$/.test(input.link) ? input.link : null,
  };
}

function makeId(now = Date.now()) {
  return `j_${String(now).padStart(13, '0')}_${crypto.randomBytes(3).toString('hex')}`;
}

export function createJournal({ store = createOpsStore(), inventoryStore = null } = {}) {
  async function add(input, { undo = null } = {}) {
    const entry = normalizeEntry(input);
    const id = makeId();
    const writes = [];
    if (undo?.kind === 'prices' && Array.isArray(undo.items) && undo.items.length && SUPPLIER_KEYS.has(undo.supplierKey)) {
      const chunks = [];
      for (let i = 0; i < undo.items.length; i += UNDO_CHUNK) chunks.push(undo.items.slice(i, i + UNDO_CHUNK));
      chunks.forEach((chunk, n) => writes.push([`u_${id.slice(2)}_${n}`, chunk]));
      entry.undo = { kind: 'prices', supplierKey: undo.supplierKey, chunks: chunks.length, items: undo.items.length, status: 'available' };
    }
    writes.push([id, entry]);
    await store.setMany(writes);
    void prune().catch(() => undefined);
    return { id, ...entry };
  }

  async function prune() {
    const entries = await store.list('j_');
    const old = entries.slice(MAX_ENTRIES);
    if (!old.length) return;
    const keys = [];
    for (const e of old) {
      keys.push(e.key);
      for (let n = 0; n < (e.value.undo?.chunks || 0); n++) keys.push(`u_${e.key.slice(2)}_${n}`);
    }
    await store.remove(keys);
  }

  /** Journal entries + Inventory V2 runs, newest first. */
  async function list({ limit = 200 } = {}) {
    const [own, runs] = await Promise.all([
      store.list('j_'),
      (inventoryStore || createInventoryStore()).history().catch(() => []),
    ]);
    const entries = own.map((e) => ({ id: e.key, ...e.value }));
    for (const run of runs) {
      entries.push({
        id: `run_${run.runId}`,
        type: run.operation === 'backfill' ? 'mapping' : 'inventory',
        at: run.finishedAt || run.startedAt,
        title: run.operation === 'backfill' ? 'Свързване на продукти с доставчика' : 'Наличности обновени в Shopify',
        detail: run.status === 'complete' ? '' : 'частично завършено',
        supplier: SUPPLIER_KEYS.has(run.supplier) ? run.supplier : null,
        source: 'dashboard',
        counts: { ok: run.totals?.updated || 0, skipped: run.totals?.skipped || 0, failed: run.totals?.errors || 0 },
        examples: (run.recentUpdates || []).slice(0, 8).map((u) => ({ label: u.title || u.sku || '', before: String(u.before ?? ''), after: String(u.after ?? '') })),
        link: '/inventory',
      });
    }
    return entries.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
  }

  async function get(id) {
    if (!/^j_\d{13}_[0-9a-f]{6}$/.test(id)) return null;
    return store.get(id);
  }

  async function undoItems(id, entry) {
    const items = [];
    for (let n = 0; n < (entry.undo?.chunks || 0); n++) items.push(...((await store.get(`u_${id.slice(2)}_${n}`)) || []));
    return items;
  }

  async function markUndone(id, entry, result) {
    await store.set(id, { ...entry, undo: { ...entry.undo, status: 'done', undoneAt: new Date().toISOString(), result } });
  }

  return { add, list, get, undoItems, markUndone, prune };
}
