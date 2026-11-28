import { useEffect, useMemo, useRef, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Select } from '../components/ui/Select';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { ProductDrawer } from '../components/missing/ProductDrawer';
import { AlertIcon, BoxIcon, CheckIcon, DownloadIcon, EyeOffIcon, ExternalIcon, InfoIcon, RefreshIcon, SearchIcon, UploadIcon } from '../components/ui/Icons';
import { exportStatus, meaningfulWarnings, reasonText, type ExportStatus } from '../lib/missingStatus';
import { addJournal, draftGoneProducts, exportMissingProducts, getGoneFromFeed, getMissingCategories, getMissingOverview, getMissingSuppliers, publishMissingProducts, scanMissingProducts } from '../lib/api';
import { ago, downloadBlob, eur, fmt, navigate, toCsv } from '../lib/format';
import { useHealth } from '../lib/useHealth';
import type { FeedInfo, GoneReport, MatchKind, MissingOverview, MissingProductRow, MissingProductsScanResult, MissingSupplier, OverviewCategory, PublishItemResult, SupplierCategory, SupplierKey } from '../lib/types';

type RowFilter = 'all' | 'ready' | 'notes' | 'blocked' | 'inStock';
type Tab = 'new' | 'gone';
type CatItem = { id: string; displayName: string; sub: string; total: number; missing: number | null; missingInStock: number | null; present: number | null; scannable: boolean };

const PUBLISH_BATCH = 10;
const GONE_BATCH = 50;
const matchLabel: Record<MatchKind, string> = { identity: 'свързан', sku: 'нов SKU', 'legacy-sku': 'стар SKU', barcode: 'баркод' };
const statusPill: Record<ExportStatus, { tone: 'ok' | 'warn' | 'err'; label: string }> = {
  ready: { tone: 'ok', label: 'Готов' },
  notes: { tone: 'warn', label: 'Със забележки' },
  blocked: { tone: 'err', label: 'Не може' },
};
const skipReason: Record<string, string> = {
  'already-in-shopify': 'вече е в Shopify',
  'sku-exists': 'SKU вече съществува',
  'handle-exists': 'има продукт със същия адрес',
  'duplicate-supplier-sku': 'дублиран код при доставчика',
  'missing-title': 'липсва име',
  'missing-price': 'липсва цена',
  'missing-sku': 'липсва код',
};
const goneReason: Record<string, string> = { 'identity-gone': 'кодът вече го няма във фийда', 'no-feed-match': 'няма съвпадение във фийда', 'no-identifiers': 'няма SKU и баркод' };

const toNum = (v: string) => Number.parseFloat(String(v || '').replace(',', '.'));
const hasStock = (row: MissingProductRow) => { const n = toNum(row.stock); return Number.isFinite(n) && n > 0; };
function heat(missing: number, max: number) {
  if (!missing) return 'h0';
  const r = missing / Math.max(1, max);
  return r > 0.5 ? 'h3' : r > 0.15 ? 'h2' : 'h1';
}

function FeedChip({ feed }: { feed: FeedInfo | null }) {
  if (!feed) return null;
  return (
    <span className={`feed-chip${feed.source === 'url' ? '' : ' is-file'}`} title={feed.sourceLabel}>
      <i aria-hidden="true" />
      {feed.source === 'url' ? 'Live фийд' : 'Локален файл'} · {fmt(feed.productCount)} продукта · {ago(feed.snapshotAt)}
    </span>
  );
}

export function MissingProductsPage() {
  const { snapshot } = useHealth();
  const [suppliers, setSuppliers] = useState<MissingSupplier[]>([]);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [supplier, setSupplier] = useState<SupplierKey | ''>('');
  const [tab, setTab] = useState<Tab>('new');
  const [feed, setFeed] = useState<FeedInfo | null>(null);
  const [categories, setCategories] = useState<SupplierCategory[]>([]);
  const [overview, setOverview] = useState<MissingOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [catSearch, setCatSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [categoryId, setCategoryId] = useState('');
  const [result, setResult] = useState<MissingProductsScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<RowFilter>('all');
  const [search, setSearch] = useState('');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [showMatches, setShowMatches] = useState(false);
  const [created, setCreated] = useState<Record<string, PublishItemResult>>({});
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [upload, setUpload] = useState<{ phase: 'confirm' | 'running' | 'done'; ids: string[]; status: 'DRAFT' | 'ACTIVE'; results: PublishItemResult[]; error?: string } | null>(null);
  const stopUpload = useRef(false);
  const [gone, setGone] = useState<GoneReport | null>(null);
  const [goneLoading, setGoneLoading] = useState(false);
  const [goneSelected, setGoneSelected] = useState<Set<string>>(() => new Set());
  const [goneConfirm, setGoneConfirm] = useState(false);
  const [goneProgress, setGoneProgress] = useState<{ done: number; total: number } | null>(null);
  const [goneMessage, setGoneMessage] = useState('');
  const [goneError, setGoneError] = useState('');
  const [goneSearch, setGoneSearch] = useState('');

  useEffect(() => {
    getMissingSuppliers()
      .then((data) => {
        const available = data.suppliers.filter((s) => s.available);
        setSuppliers(available);
        setUnavailable(data.suppliers.filter((s) => !s.available && s.unavailableReason).map((s) => s.unavailableReason as string));
        const wanted = new URLSearchParams(window.location.search).get('supplier');
        setSupplier((available.find((s) => s.key === wanted) || available[0])?.key || '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Доставчиците не можаха да се заредят.'));
  }, []);

  useEffect(() => {
    if (!supplier) return;
    let alive = true;
    setCategories([]); setOverview(null); setCategoryId(''); setResult(null); setSelected(new Set()); setCreated({});
    setGone(null); setGoneSelected(new Set()); setGoneMessage(''); setGoneError(''); setError(''); setNotice(''); setFeed(null);
    getMissingCategories(supplier)
      .then((data) => { if (alive) { setCategories(data.categories); setFeed(data.feed || null); } })
      .catch((err) => alive && setError(err instanceof Error ? err.message : 'Категориите не можаха да се заредят.'));
    setOverviewLoading(true);
    getMissingOverview(supplier)
      .then((data) => { if (alive) { setOverview(data); if (data.feed) setFeed(data.feed); } })
      .catch((err) => alive && setError(err instanceof Error ? err.message : 'Сравнението с Shopify не бе изпълнено.'))
      .finally(() => alive && setOverviewLoading(false));
    return () => { alive = false; };
  }, [supplier]);

  useEffect(() => {
    if (tab === 'gone' && supplier && !gone && !goneLoading) void loadGone(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, supplier]);

  const supplierInfo = suppliers.find((s) => s.key === supplier) || null;

  const catItems = useMemo<CatItem[]>(() => {
    const byId = new Map<string, OverviewCategory>((overview?.categories || []).map((c) => [c.id, c]));
    const items: CatItem[] = categories.map((c) => {
      const o = byId.get(c.id);
      return {
        id: c.id, displayName: c.displayName, sub: [c.hasParent ? c.parentPath : '', c.hasTranslation ? c.originalName : ''].filter(Boolean).join(' · '),
        total: o?.total ?? c.productCount, missing: o ? o.missing : null, missingInStock: o ? o.missingInStock : null, present: o ? o.present : null, scannable: true,
      };
    });
    if (!categories.length && overview) {
      for (const o of overview.categories) items.push({ id: o.id, displayName: o.displayName, sub: o.parentPath, total: o.total, missing: o.missing, missingInStock: o.missingInStock, present: o.present, scannable: o.scannable });
    }
    const q = catSearch.trim().toLocaleLowerCase();
    return items
      .filter((c) => !q || `${c.displayName} ${c.sub}`.toLocaleLowerCase().includes(q))
      .filter((c) => !onlyMissing || c.missing == null || c.missing > 0)
      .sort((a, b) => (b.missing ?? -1) - (a.missing ?? -1) || b.total - a.total);
  }, [categories, overview, catSearch, onlyMissing]);
  const maxMissing = catItems.reduce((m, c) => Math.max(m, c.missing || 0), 0);

  async function openCategory(id: string) {
    if (!supplier || scanning) return;
    setCategoryId(id); setScanning(true); setError(''); setResult(null); setSelected(new Set()); setFilter('all'); setSearch(''); setPage(1); setShowMatches(false); setNotice('');
    try {
      const data = await scanMissingProducts(supplier, id);
      setResult(data);
      if (data.feed) setFeed(data.feed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Проверката не бе изпълнена.');
    } finally {
      setScanning(false);
    }
  }

  const rows = useMemo(() => result?.missingProducts || [], [result]);
  const rowCounts = useMemo(() => ({
    all: rows.length,
    ready: rows.filter((r) => exportStatus(r) === 'ready').length,
    notes: rows.filter((r) => exportStatus(r) === 'notes').length,
    blocked: rows.filter((r) => exportStatus(r) === 'blocked').length,
    inStock: rows.filter(hasStock).length,
  }), [rows]);
  const visible = useMemo(() => {
    let list = rows;
    if (filter === 'inStock') list = list.filter(hasStock);
    else if (filter !== 'all') list = list.filter((r) => exportStatus(r) === filter);
    const q = search.trim().toLocaleLowerCase();
    if (q) list = list.filter((r) => `${r.supplierSku} ${r.title}`.toLocaleLowerCase().includes(q));
    return list;
  }, [rows, filter, search]);
  useEffect(() => setPage(1), [filter, search, pageSize]);
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageRows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectable = (r: MissingProductRow) => r.importable && !created[r.id];
  const pageSelectable = pageRows.filter(selectable);
  const allPageSelected = pageSelectable.length > 0 && pageSelectable.every((r) => selected.has(r.id));
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedNoStock = selectedRows.filter((r) => !hasStock(r)).length;
  const selectedNotes = selectedRows.filter((r) => meaningfulWarnings(r).length).length;
  const selectedImages = selectedRows.reduce((s, r) => s + r.imageCount, 0);
  const createdCount = Object.values(created).filter((r) => r.status === 'created').length;

  function toggle(id: string) {
    setSelected((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function togglePage() {
    setSelected((cur) => {
      const next = new Set(cur);
      if (allPageSelected) pageSelectable.forEach((r) => next.delete(r.id)); else pageSelectable.forEach((r) => next.add(r.id));
      return next;
    });
  }
  function selectVisible() { setSelected(new Set(visible.filter(selectable).map((r) => r.id))); }

  async function onExport() {
    if (!supplier || !categoryId || !selected.size) return;
    setExporting(true); setError('');
    try {
      const data = await exportMissingProducts(supplier, categoryId, Array.from(selected));
      downloadBlob(data.blob, data.filename);
      setNotice(`CSV е изтеглен: ${fmt(data.summary?.exported || 0)} продукта${data.summary?.excluded ? `, ${fmt(data.summary.excluded)} изключени` : ''}. Импортирайте го от Shopify → Продукти → Импорт.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV файлът не можа да бъде генериран.');
    } finally {
      setExporting(false);
    }
  }

  async function runUpload() {
    if (!upload || !supplier || !categoryId) return;
    const { ids, status } = upload;
    stopUpload.current = false;
    setUpload({ ...upload, phase: 'running', results: [] });
    const collected: PublishItemResult[] = [];
    let failure = '';
    for (let i = 0; i < ids.length; i += PUBLISH_BATCH) {
      if (stopUpload.current) break;
      try {
        const res = await publishMissingProducts(supplier, categoryId, ids.slice(i, i + PUBLISH_BATCH), status);
        collected.push(...res.results);
        setCreated((prev) => ({ ...prev, ...Object.fromEntries(res.results.filter((r) => r.status === 'created' || r.reason === 'already-in-shopify' || r.reason === 'sku-exists').map((r) => [r.id, r])) }));
        setUpload((u) => (u ? { ...u, results: [...collected] } : u));
        if (res.counts.failed) { failure = 'Качването спря при грешка. Направеното е запазено — проверете списъка.'; break; }
      } catch (err) {
        failure = err instanceof Error ? err.message : 'Качването бе прекъснато.';
        break;
      }
    }
    const done = collected.filter((r) => r.status === 'created').length;
    if (done) void addJournal({ type: 'upload', supplier: supplier as SupplierKey, title: `Качени ${done} нови продукта ${status === 'DRAFT' ? 'като чернови' : 'като активни'}`, detail: result?.category.displayName || '', counts: { ok: done, skipped: collected.filter((r) => r.status === 'skipped').length, failed: collected.filter((r) => r.status === 'failed').length }, examples: collected.filter((r) => r.status === 'created').slice(0, 8).map((r) => ({ label: r.sku || '', before: '', after: r.title || '' })), link: `/missing-products?supplier=${supplier}` });
    setSelected(new Set());
    setUpload((u) => (u ? { ...u, phase: 'done', results: [...collected], error: failure || undefined } : u));
    if (done && overview) {
      setOverview({ ...overview, totals: { ...overview.totals, missing: Math.max(0, overview.totals.missing - done) }, categories: overview.categories.map((c) => (c.id === categoryId ? { ...c, missing: Math.max(0, c.missing - done), present: c.present + done } : c)) });
    }
  }

  async function loadGone(fresh: boolean) {
    if (!supplier) return;
    setGoneLoading(true); setGoneError(''); setGoneSelected(new Set());
    try { setGone(await getGoneFromFeed(supplier, fresh)); }
    catch (err) { setGoneError(err instanceof Error ? err.message : 'Отчетът не бе изпълнен.'); }
    finally { setGoneLoading(false); }
  }

  async function draftGone() {
    if (!supplier || !goneSelected.size) return;
    setGoneConfirm(false);
    const ids = Array.from(goneSelected);
    const totals = { drafted: 0, skipped: 0, failed: 0 };
    setGoneError(''); setGoneMessage('');
    setGoneProgress({ done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += GONE_BATCH) {
        const r = await draftGoneProducts(supplier, ids.slice(i, i + GONE_BATCH));
        totals.drafted += r.counts.drafted; totals.skipped += r.counts.skipped; totals.failed += r.counts.failed;
        setGoneProgress({ done: Math.min(ids.length, i + GONE_BATCH), total: ids.length });
        if (r.counts.failed) break;
      }
    } catch (err) {
      setGoneError(err instanceof Error ? err.message : 'Операцията бе спряна.');
    } finally {
      setGoneProgress(null);
      setGoneMessage(`${fmt(totals.drafted)} продукта са скрити (чернова) · ${fmt(totals.skipped)} пропуснати · ${fmt(totals.failed)} грешки.`);
      if (totals.drafted) void addJournal({ type: 'hide', supplier: supplier as SupplierKey, title: `Скрити ${totals.drafted} продукта, изчезнали от фийда`, counts: { ok: totals.drafted, skipped: totals.skipped, failed: totals.failed }, link: `/missing-products?supplier=${supplier}` });
      await loadGone(true);
    }
  }

  const goneVisible = useMemo(() => {
    const q = goneSearch.trim().toLocaleLowerCase();
    return (gone?.products || []).filter((p) => !q || `${p.title} ${p.skus.join(' ')}`.toLocaleLowerCase().includes(q));
  }, [gone, goneSearch]);
  const goneActive = goneVisible.filter((p) => p.status === 'ACTIVE');

  function exportGone() {
    if (!gone) return;
    downloadBlob(new Blob([toCsv(['Продукт', 'Статус', 'SKU', 'Причина', 'Product ID'], gone.products.map((p) => [p.title, p.status, p.skus.join(' '), p.reasons.map((r) => goneReason[r] || r).join('; '), p.productId]))], { type: 'text/csv;charset=utf-8' }), `izcheznali-${gone.vendor.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  const detailsRow = useMemo(() => rows.find((r) => r.id === detailsId) || null, [rows, detailsId]);
  const activeCat = catItems.find((c) => c.id === categoryId) || null;
  const healthFor = (key: SupplierKey) => snapshot?.suppliers[key];
  const adminBase = Object.values(created).find((r) => r.adminUrl)?.adminUrl?.replace(/\/products\/\d+$/, '/products');
  const uploadDone = upload?.results.filter((r) => r.status === 'created') || [];

  return (
    <DashboardLayout active="missing" title="Липсващи продукти" subtitle="Продукти на доставчиците, които ги няма в магазина — и обратното">
      <div className="supplier-bar">
        <div className="seg" role="tablist" aria-label="Доставчик">
          {suppliers.map((s) => {
            const h = healthFor(s.key);
            return (
              <button key={s.key} type="button" role="tab" aria-selected={supplier === s.key} className={`seg-item${supplier === s.key ? ' active' : ''}`} disabled={scanning || !!upload} onClick={() => setSupplier(s.key)}>
                {s.name}
                {h?.missing.ok && h.missing.missingInStock ? <span className="seg-count">{fmt(h.missing.missingInStock)}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="row">
          <FeedChip feed={feed} />
          {supplierInfo?.priceMultiplier ? <Pill tone="outline">Цена = доставна × {supplierInfo.priceMultiplier}</Pill> : null}
        </div>
      </div>

      {!suppliers.length && unavailable.length ? <div className="notice is-warn"><AlertIcon /><span>Няма доставчик с достъпен фийд. {unavailable.join(' ')}</span></div> : null}
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}

      <div className="tabs" role="tablist">
        <button type="button" className={`tab${tab === 'new' ? ' active' : ''}`} onClick={() => setTab('new')}>
          Нови продукти {overview ? <Pill tone={overview.totals.missing ? 'brand' : 'ok'}>{fmt(overview.totals.missing)}</Pill> : null}
        </button>
        <button type="button" className={`tab${tab === 'gone' ? ' active' : ''}`} onClick={() => setTab('gone')}>
          Вече ги няма при доставчика {gone ? <Pill tone={gone.active ? 'warn' : 'ok'}>{fmt(gone.active)}</Pill> : null}
        </button>
      </div>

      {tab === 'new' ? (
        <div className="master-detail">
          <aside className="card cat-panel">
            <div className="cat-panel-head">
              <div className="row-between">
                <b className="strong">Категории</b>
                {overviewLoading ? <span className="muted row" style={{ fontSize: 12 }}><span className="spinner" />сравнява се…</span> : overview ? <span className="muted" style={{ fontSize: 12 }}>{fmt(overview.totals.categoriesWithMissing)} с липсващи</span> : null}
              </div>
              <label className="search"><SearchIcon /><input value={catSearch} onChange={(e) => setCatSearch(e.target.value)} placeholder="Търси категория" aria-label="Търси категория" /></label>
              <div className="chips">
                <button type="button" className={`chip${onlyMissing ? ' active' : ''}`} onClick={() => setOnlyMissing(true)}>С липсващи</button>
                <button type="button" className={`chip${!onlyMissing ? ' active' : ''}`} onClick={() => setOnlyMissing(false)}>Всички</button>
              </div>
            </div>
            <ul className="cat-list">
              {!catItems.length && !categories.length && !overview ? [0, 1, 2, 3, 4, 5].map((i) => <li key={i} className="skeleton" style={{ height: 44, margin: 4 }} />) : null}
              {catItems.map((c) => (
                <li key={c.id}>
                  <button type="button" className={`cat-item${categoryId === c.id ? ' active' : ''}`} disabled={!c.scannable} onClick={() => void openCategory(c.id)}>
                    <span style={{ minWidth: 0 }}>
                      <b>{c.displayName}</b>
                      <small>{c.missing != null ? `${fmt(c.present ?? 0)} от ${fmt(c.total)} в магазина${c.missingInStock ? ` · ${fmt(c.missingInStock)} с наличност` : ''}` : `${fmt(c.total)} продукта`}</small>
                      {c.missing != null ? <div className="cat-mini"><span style={{ width: `${((c.present ?? 0) / Math.max(1, c.total)) * 100}%` }} /></div> : null}
                    </span>
                    <span className={`cat-count ${c.missing == null ? 'h0' : heat(c.missing, maxMissing)}`}>{c.missing == null ? '…' : fmt(c.missing)}</span>
                  </button>
                </li>
              ))}
              {catItems.length === 0 && (categories.length || overview) ? <li className="empty-state" style={{ padding: 24 }}><b>Няма категории</b><p>{onlyMissing ? 'Всички продукти вече са в магазина.' : 'Няма съвпадения.'}</p></li> : null}
            </ul>
            {overview ? <div className="cat-panel-foot">Сравнено {ago(overview.generatedAt)} с {fmt(overview.totals.shopifyVariants)} продукта в Shopify</div> : null}
          </aside>

          <section className="stack" style={{ gap: 16, minWidth: 0 }}>
            {!categoryId ? (
              <div className="card">
                <div className="card-head is-flat"><div><h2>{supplierInfo?.name || 'Доставчик'} · обобщение</h2><p className="card-sub">Изберете категория вляво, за да видите продуктите и да ги добавите в магазина.</p></div></div>
                <div className="card-body">
                  {overview ? (
                    <div className="kpi-grid">
                      <div className="kpi is-brand"><span className="kpi-label"><span className="kpi-ico"><BoxIcon /></span>Липсват в магазина</span><span className="kpi-value">{fmt(overview.totals.missing)}</span><span className="kpi-foot">{fmt(overview.totals.missingInStock)} с наличност при доставчика</span></div>
                      <div className="kpi is-ok"><span className="kpi-label"><span className="kpi-ico"><CheckIcon /></span>Вече в магазина</span><span className="kpi-value">{fmt(overview.totals.alreadyInShopify)}</span><span className="kpi-foot">от {fmt(overview.totals.supplierProducts)} във фийда</span></div>
                      <div className="kpi is-err"><span className="kpi-label"><span className="kpi-ico"><AlertIcon /></span>Без цена или име</span><span className="kpi-value">{fmt(overview.totals.blocked)}</span><span className="kpi-foot">не могат да се качат</span></div>
                      <div className="kpi is-info"><span className="kpi-label"><span className="kpi-ico"><InfoIcon /></span>При друг доставчик</span><span className="kpi-value">{fmt(overview.totals.otherVendor)}</span><span className="kpi-foot">кодът е под друг vendor</span></div>
                    </div>
                  ) : (
                    <div className="stack"><Progress text="Сравняват се всички продукти на доставчика с магазина…" /><div className="kpi-grid">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 104 }} />)}</div></div>
                  )}
                  {overview ? (
                    <div className="stack" style={{ marginTop: 18 }}>
                      <b className="strong">Най-много липсващи</b>
                      <div className="chips">
                        {overview.categories.filter((c) => c.missing > 0 && c.scannable).slice(0, 8).map((c) => (
                          <button key={c.id} type="button" className="chip" onClick={() => void openCategory(c.id)}>{c.displayName} <span className="chip-count">{fmt(c.missing)}</span></button>
                        ))}
                        {!overview.totals.missing ? <span className="muted">Всички продукти на доставчика вече са в магазина. 🎉</span> : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="card">
                <div className="detail-head">
                  <div style={{ minWidth: 0 }}>
                    <p className="eyebrow">{supplierInfo?.name}</p>
                    <h2>{result?.category.displayName || activeCat?.displayName || 'Категория'}</h2>
                    {result?.category.hasTranslation ? <p className="card-sub">{result.category.originalName}</p> : null}
                  </div>
                  <div className="row">
                    <Button size="sm" variant="ghost" icon={<RefreshIcon />} disabled={scanning} onClick={() => void openCategory(categoryId)}>Провери отново</Button>
                  </div>
                </div>
                <dl className="detail-kpis">
                  <div><dt>Във фийда</dt><dd>{result ? fmt(result.totals.supplierProducts) : '—'}</dd></div>
                  <div><dt>В магазина</dt><dd>{result ? fmt(result.totals.alreadyInShopify + createdCount) : '—'}</dd></div>
                  <div><dt>Липсват</dt><dd className="is-brand">{result ? fmt(Math.max(0, result.totals.missing - createdCount)) : '—'}</dd></div>
                  <div><dt>С наличност</dt><dd>{result ? fmt(rowCounts.inStock) : '—'}</dd></div>
                </dl>
                {result?.totals.matchBreakdown ? (
                  <div className="match-strip">
                    <span>Намерени в магазина по:</span>
                    {(Object.keys(matchLabel) as MatchKind[]).filter((k) => result.totals.matchBreakdown?.[k]).map((k) => <Pill key={k} tone="outline">{matchLabel[k]} · {fmt(result.totals.matchBreakdown?.[k])}</Pill>)}
                    {result.reviewMatches?.length ? <button type="button" className="link-btn" onClick={() => setShowMatches((v) => !v)}>{showMatches ? 'Скрий' : `${fmt(result.reviewMatches.length)} за ръчна проверка`}</button> : null}
                  </div>
                ) : null}
                {showMatches && result?.reviewMatches?.length ? (
                  <div className="table-wrap is-tall" style={{ maxHeight: 320, borderBottom: '1px solid var(--line)' }}>
                    <table className="table">
                      <thead><tr><th>Продукт във фийда</th><th>Код</th><th>Намерен по</th><th>В Shopify</th><th /></tr></thead>
                      <tbody>
                        {result.reviewMatches.map((m) => (
                          <tr key={m.id}>
                            <td className="cell-title"><span className="t">{m.title || '—'}</span></td>
                            <td><span className="mono">{m.supplierSku}</span></td>
                            <td><Pill tone={m.otherVendor ? 'info' : 'warn'}>{m.otherVendor ? `друг vendor · ${m.shopifyVendor}` : matchLabel[m.matchKind]}</Pill></td>
                            <td className="cell-title"><span className="t">{m.shopifyTitle}</span><small className="mono">{m.shopifySku}</small></td>
                            <td className="cell-actions">{m.matchKind === 'legacy-sku' && !m.otherVendor ? <button type="button" className="link-btn" onClick={() => navigate(`/sku-migration?supplier=${supplier}`)}>Смени SKU →</button> : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {scanning ? (
                  <div className="card-body stack"><Progress text="Сравняват се продуктите от категорията с магазина…" />{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 52 }} />)}</div>
                ) : result ? (
                  <>
                    <div className="table-toolbar">
                      <div className="chips">
                        {([['all', 'Всички'], ['ready', 'Готови'], ['notes', 'Със забележки'], ['blocked', 'Не могат'], ['inStock', 'С наличност']] as const).map(([key, label]) => (
                          <button key={key} type="button" className={`chip${filter === key ? ' active' : ''}`} onClick={() => setFilter(key)}>{label} <span className="chip-count">{fmt(rowCounts[key])}</span></button>
                        ))}
                      </div>
                      <div className="row">
                        <label className="search"><SearchIcon /><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Код или име" aria-label="Търсене" /></label>
                        <Button size="sm" variant="ghost" disabled={!visible.some(selectable)} onClick={selectVisible}>Избери всички {fmt(visible.filter(selectable).length)}</Button>
                      </div>
                    </div>
                    {notice ? <div className="notice is-ok" style={{ margin: '12px 16px 0' }}><CheckIcon />{notice}</div> : null}
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th className="col-check"><input type="checkbox" aria-label="Избери страницата" checked={allPageSelected} disabled={!pageSelectable.length} onChange={togglePage} /></th>
                            <th className="col-thumb" />
                            <th>Продукт</th>
                            <th className="num">Доставна</th>
                            <th className="num">Цена в магазина</th>
                            <th className="num">Наличност</th>
                            <th>Статус</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {pageRows.map((row) => {
                            const st = exportStatus(row);
                            const done = created[row.id];
                            return (
                              <tr key={row.id} className={done ? 'is-done' : selected.has(row.id) ? 'is-selected' : ''}>
                                <td className="col-check"><input type="checkbox" aria-label={`Избери ${row.supplierSku}`} checked={selected.has(row.id)} disabled={!selectable(row)} onChange={() => toggle(row.id)} /></td>
                                <td className="col-thumb">{row.imageUrls[0] ? <img className="thumb" src={row.imageUrls[0]} alt="" loading="lazy" /> : <span className="thumb is-empty">няма</span>}</td>
                                <td className="cell-title">
                                  <span className="t" title={row.title}>{row.title || '—'}</span>
                                  <small><span className="mono">{row.supplierSku}</span>{row.imageCount ? ` · ${row.imageCount} снимки` : ''}</small>
                                </td>
                                <td className="num">{eur(toNum(row.supplierPrice))}</td>
                                <td className="num"><b className="strong">{eur(toNum(row.shopifyPrice))}</b></td>
                                <td className="num">{hasStock(row) ? fmt(toNum(row.stock)) : <span className="faint">{row.stock || row.availability || '0'}</span>}</td>
                                <td>
                                  {done ? (
                                    done.adminUrl ? <a className="pill is-ok" href={done.adminUrl} target="_blank" rel="noreferrer">✓ В Shopify <ExternalIcon size={12} /></a> : <Pill tone="ok">✓ В Shopify</Pill>
                                  ) : (
                                    <Pill tone={statusPill[st].tone} title={[...row.validationErrors, ...meaningfulWarnings(row)].map(reasonText).join(' · ') || undefined}>{statusPill[st].label}</Pill>
                                  )}
                                </td>
                                <td className="cell-actions"><button type="button" className="link-btn" onClick={() => setDetailsId(row.id)}>Детайли</button></td>
                              </tr>
                            );
                          })}
                          {!pageRows.length ? <tr><td colSpan={8} className="empty"><b>{rows.length ? 'Няма продукти за този филтър' : 'Няма липсващи продукти'}</b>{rows.length ? 'Сменете филтъра.' : 'Всички продукти от категорията вече са в магазина.'}</td></tr> : null}
                        </tbody>
                      </table>
                    </div>
                    <div className="pager">
                      <span>{visible.length ? `${fmt((currentPage - 1) * pageSize + 1)}–${fmt((currentPage - 1) * pageSize + pageRows.length)} от ${fmt(visible.length)}` : '0 продукта'}</span>
                      <div className="pager-actions">
                        <div style={{ width: 116 }}><Select<string> value={String(pageSize)} options={[{ value: '25', label: '25 на стр.' }, { value: '50', label: '50 на стр.' }, { value: '100', label: '100 на стр.' }]} ariaLabel="Редове" onChange={(v) => setPageSize(Number(v))} /></div>
                        <Button size="sm" variant="ghost" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Назад</Button>
                        <span>{currentPage} / {totalPages}</span>
                        <Button size="sm" variant="ghost" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>Напред</Button>
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
            )}

            {selected.size ? (
              <div className="actionbar">
                <div><b>{fmt(selected.size)} избрани</b><small>{selectedNoStock ? `${fmt(selectedNoStock)} без наличност · ` : ''}{fmt(selectedImages)} снимки</small></div>
                <div className="row">
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Изчисти</Button>
                  <Button size="sm" variant="secondary" icon={<DownloadIcon />} disabled={exporting} onClick={() => void onExport()}>{exporting ? 'Генериране…' : 'CSV'}</Button>
                  <Button size="sm" variant="primary" icon={<UploadIcon />} onClick={() => setUpload({ phase: 'confirm', ids: Array.from(selected), status: 'DRAFT', results: [] })}>Качи в Shopify</Button>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      ) : (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>В магазина, но вече ги няма при доставчика</h2>
              <p className="card-sub">Продукти с vendor „{supplierInfo?.vendor || '—'}“, чиито кодове липсват във всички фийдове на този vendor{gone ? ` (${gone.feedsChecked.map((f) => `${f.name}: ${fmt(f.productCount)}`).join(', ')})` : ''}. Може да са спрени — или добавени ръчно. Скриването ги прави чернова, нищо не се изтрива.</p>
            </div>
            <div className="row">
              <Button size="sm" variant="ghost" icon={<DownloadIcon />} disabled={!gone?.products.length} onClick={exportGone}>CSV</Button>
              <Button size="sm" variant="secondary" icon={<RefreshIcon />} disabled={goneLoading || !!goneProgress} onClick={() => void loadGone(true)}>Провери отново</Button>
            </div>
          </div>
          {goneLoading ? <div className="card-body"><Progress text="Сравняват се продуктите в магазина с фийдовете…" /></div> : null}
          {goneProgress ? <div className="card-body"><Progress percent={Math.round((goneProgress.done / goneProgress.total) * 100)} text={`Скриват се: ${fmt(goneProgress.done)} от ${fmt(goneProgress.total)}…`} /></div> : null}
          {goneError ? <div className="card-body"><div className="notice is-error"><AlertIcon />{goneError}</div></div> : null}
          {goneMessage ? <div className="card-body" style={{ paddingBottom: 0 }}><div className="notice is-ok"><CheckIcon />{goneMessage}</div></div> : null}
          {gone?.blocked ? <div className="card-body" style={{ paddingBottom: 0 }}><div className="notice is-warn"><AlertIcon />{gone.blockedReason}</div></div> : null}
          {gone ? (
            <>
              <div className="table-toolbar">
                <div className="row">
                  <Pill tone="warn">{fmt(gone.active)} активни</Pill>
                  <span className="muted" style={{ fontSize: 12.5 }}>{fmt(gone.products.length)} общо от {fmt(gone.vendorProducts)} продукта с vendor {gone.vendor}</span>
                </div>
                <div className="row">
                  <label className="search"><SearchIcon /><input value={goneSearch} onChange={(e) => setGoneSearch(e.target.value)} placeholder="Име или SKU" aria-label="Търсене" /></label>
                  <Button size="sm" variant="ghost" disabled={!goneActive.length || gone.blocked} onClick={() => setGoneSelected(new Set(goneActive.map((p) => p.productId)))}>Избери активните</Button>
                </div>
              </div>
              <div className="table-wrap is-tall">
                <table className="table">
                  <thead><tr><th className="col-check" /><th>Продукт</th><th>SKU</th><th>Статус</th><th>Защо</th></tr></thead>
                  <tbody>
                    {goneVisible.slice(0, 500).map((p) => (
                      <tr key={p.productId} className={goneSelected.has(p.productId) ? 'is-selected' : ''}>
                        <td className="col-check"><input type="checkbox" aria-label={`Избери ${p.title}`} disabled={p.status !== 'ACTIVE' || gone.blocked} checked={goneSelected.has(p.productId)} onChange={() => setGoneSelected((cur) => { const n = new Set(cur); if (n.has(p.productId)) n.delete(p.productId); else n.add(p.productId); return n; })} /></td>
                        <td className="cell-title"><span className="t" title={p.title}>{p.title}</span>{p.variants > 1 ? <small>{p.variants} варианта</small> : null}</td>
                        <td><span className="mono">{p.skus.slice(0, 2).join(', ') || '—'}{p.skus.length > 2 ? ` +${p.skus.length - 2}` : ''}</span></td>
                        <td><Pill tone={p.status === 'ACTIVE' ? 'warn' : 'neutral'}>{p.status === 'ACTIVE' ? 'Активен' : p.status === 'DRAFT' ? 'Чернова' : p.status}</Pill></td>
                        <td className="muted">{p.reasons.map((r) => goneReason[r] || r).join(' · ')}</td>
                      </tr>
                    ))}
                    {!goneVisible.length ? <tr><td colSpan={5} className="empty"><b>Няма такива продукти</b>Всички продукти на този vendor са във фийда.</td></tr> : null}
                  </tbody>
                </table>
              </div>
              {goneVisible.length > 500 ? <div className="pager"><span>Показани са първите 500. Пълният списък е в CSV.</span></div> : null}
            </>
          ) : null}
          {goneSelected.size ? (
            <div className="card-body">
              <div className="actionbar">
                <div><b>{fmt(goneSelected.size)} избрани</b><small>ще станат чернова и няма да се виждат в магазина</small></div>
                <div className="row">
                  <Button size="sm" variant="ghost" onClick={() => setGoneSelected(new Set())}>Изчисти</Button>
                  <Button size="sm" variant="primary" icon={<EyeOffIcon />} disabled={gone?.blocked || !!goneProgress} onClick={() => setGoneConfirm(true)}>Скрий от магазина</Button>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      )}

      {upload ? (
        <div className="modal-overlay" onMouseDown={() => upload.phase !== 'running' && setUpload(null)}>
          <div className="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="upload-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><UploadIcon /></div>
            {upload.phase === 'confirm' ? (
              <>
                <h3 id="upload-title">Качване на {fmt(upload.ids.length)} продукта в Shopify</h3>
                <p className="modal-sub">{supplierInfo?.name} · {result?.category.displayName}. Продуктите се създават директно — без CSV и ръчен импорт.</p>
                <div className="grid grid-2" style={{ gap: 10 }}>
                  <button type="button" className={`radio-card${upload.status === 'DRAFT' ? ' active' : ''}`} onClick={() => setUpload({ ...upload, status: 'DRAFT' })}>
                    <span className="radio-dot" /><span><b>Като чернова (препоръчително)</b><small>Невидими за клиентите, докато не ги прегледате и публикувате.</small></span>
                  </button>
                  <button type="button" className={`radio-card${upload.status === 'ACTIVE' ? ' active' : ''}`} onClick={() => setUpload({ ...upload, status: 'ACTIVE' })}>
                    <span className="radio-dot" /><span><b>Веднага активни</b><small>Появяват се в магазина веднага след качването.</small></span>
                  </button>
                </div>
                <ul className="summary-list" style={{ marginTop: 14 }}>
                  <li><span>Продукти</span><b>{fmt(upload.ids.length)}</b></li>
                  <li><span>Снимки</span><b>{fmt(selectedRows.reduce((s, r) => s + r.imageCount, 0))}</b></li>
                  <li><span>Без наличност</span><b>{fmt(selectedNoStock)}</b></li>
                  {selectedNotes ? <li><span>Със забележки (напр. без снимка)</span><b>{fmt(selectedNotes)}</b></li> : null}
                </ul>
                <ul className="check-list">
                  <li>Цена = доставна × {supplierInfo?.priceMultiplier}; себестойността също се записва</li>
                  <li>Наличност от фийда за локацията на магазина</li>
                  <li>Тип и тагове от категорията, vendor „{supplierInfo?.vendor}“</li>
                  <li>Преди всеки продукт проверяваме отново дали вече не съществува</li>
                  <li className="no">Текстовете остават на езика на доставчика — преведете ги в Shopify</li>
                </ul>
                <div className="modal-actions">
                  <Button variant="ghost" onClick={() => setUpload(null)}>Отказ</Button>
                  <Button variant="primary" icon={<UploadIcon />} onClick={() => void runUpload()}>Качи {fmt(upload.ids.length)} {upload.status === 'DRAFT' ? 'като чернови' : 'активни'}</Button>
                </div>
              </>
            ) : (
              <>
                <h3 id="upload-title">{upload.phase === 'running' ? 'Качване…' : upload.error ? 'Качването спря' : 'Готово'}</h3>
                <p className="modal-sub">{fmt(uploadDone.length)} създадени · {fmt(upload.results.filter((r) => r.status === 'skipped').length)} пропуснати · {fmt(upload.results.filter((r) => r.status === 'failed').length)} грешки · от {fmt(upload.ids.length)}</p>
                <Progress percent={Math.round((upload.results.length / Math.max(1, upload.ids.length)) * 100)} />
                {upload.error ? <div className="notice is-error" style={{ marginTop: 12 }}><AlertIcon />{upload.error}</div> : null}
                <ul className="upload-list">
                  {upload.results.map((r) => (
                    <li key={r.id}>
                      <span className={r.status === 'created' ? 'u-ok' : r.status === 'skipped' ? 'u-skip' : 'u-err'}>{r.status === 'created' ? '✓' : r.status === 'skipped' ? '–' : '!'}</span>
                      <span style={{ minWidth: 0 }}><b>{r.title || r.sku || r.id}</b><small>{r.status === 'created' ? `${r.productStatus === 'ACTIVE' ? 'активен' : 'чернова'} · ${r.images || 0} снимки` : skipReason[r.reason || ''] || r.reason}</small></span>
                      {r.adminUrl ? <a href={r.adminUrl} target="_blank" rel="noreferrer" className="link-btn">Отвори <ExternalIcon size={12} /></a> : <span />}
                    </li>
                  ))}
                  {upload.phase === 'running' ? <li><span className="spinner" /><span className="muted">Създават се продуктите и снимките…</span><span /></li> : null}
                </ul>
                <div className="modal-actions">
                  {upload.phase === 'running' ? (
                    <Button variant="ghost" onClick={() => { stopUpload.current = true; }}>Спри след текущата партида</Button>
                  ) : (
                    <>
                      {adminBase ? <a className="btn btn-secondary" href={`${adminBase}?status=${upload.status.toLowerCase()}`} target="_blank" rel="noreferrer">Виж в Shopify <ExternalIcon size={14} /></a> : null}
                      <Button variant="primary" onClick={() => setUpload(null)}>Затвори</Button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {goneConfirm ? (
        <div className="modal-overlay" onMouseDown={() => setGoneConfirm(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="gone-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><EyeOffIcon /></div>
            <h3 id="gone-title">Да скрия ли {fmt(goneSelected.size)} продукта?</h3>
            <p className="modal-sub">Стават „Чернова“ и изчезват от магазина. Нищо не се изтрива — може да ги активирате отново от Shopify.</p>
            <ul className="check-list">
              <li>Преди всяка партида проверяваме отново, че продуктът още липсва във фийда</li>
              <li>Само активните продукти се променят</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setGoneConfirm(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => void draftGone()}>Скрий</Button>
            </div>
          </div>
        </div>
      ) : null}

      <ProductDrawer row={detailsRow} onClose={() => setDetailsId(null)} />
    </DashboardLayout>
  );
}
