import { Fragment, useEffect, useMemo, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Select } from '../components/ui/Select';
import { Combobox, type ComboboxOption } from '../components/ui/Combobox';
import { Progress } from '../components/feedback/Progress';
import { ProductDrawer } from '../components/missing/ProductDrawer';
import { exportStatus, statusLabel, type ExportStatus } from '../lib/missingStatus';
import { draftGoneProducts, exportMissingProducts, getGoneFromFeed, getMissingCategories, getMissingOverview, getMissingSuppliers, scanMissingProducts } from '../lib/api';
import type { FeedInfo, GoneReport, MatchKind, MissingOverview, MissingProductRow, MissingProductsExportSummary, MissingProductsScanResult, MissingSupplier, SupplierCategory, SupplierKey } from '../lib/types';

const nf = new Intl.NumberFormat('bg-BG');
const fmt = (n: unknown) => nf.format(Number(n) || 0);
const eur = new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
type ReviewFilter = 'all' | 'ready' | 'notes' | 'blocked' | 'selected' | 'zeroStock';

function formatPrice(value: string) {
  const num = Number.parseFloat(String(value || '').replace(',', '.'));
  return Number.isFinite(num) ? eur.format(num) : '—';
}

function isZeroStock(row: MissingProductRow) {
  const value = Number.parseFloat(String(row.stock || '').replace(',', '.'));
  return Number.isFinite(value) && value <= 0;
}

const matchLabel: Record<MatchKind, string> = {
  identity: 'записана идентичност',
  sku: 'нов SKU',
  'legacy-sku': 'стар SKU',
  barcode: 'баркод',
};
const goneReason: Record<string, string> = {
  'identity-gone': 'идентичността липсва във фийда',
  'no-feed-match': 'няма SKU/баркод във фийда',
  'no-identifiers': 'няма SKU и баркод',
};
const GONE_BATCH = 50;

function navigate(href: string) {
  window.dispatchEvent(new CustomEvent('app:navigate', { detail: { href } }));
}

function ago(iso?: string) {
  if (!iso) return '';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'току-що';
  if (minutes < 60) return `преди ${minutes} мин`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `преди ${hours} ч`;
  return `преди ${Math.round(hours / 24)} дни`;
}

function FeedChip({ feed }: { feed: FeedInfo | null | undefined }) {
  if (!feed) return null;
  const live = feed.source === 'url';
  return (
    <div className={`feed-chip ${live ? 'is-live' : 'is-file'}`} title={feed.sourceLabel}>
      <i className="feed-chip-dot" aria-hidden="true" />
      {live ? 'Live фийд' : 'Локален XML'} · зареден {ago(feed.snapshotAt)} · {fmt(feed.productCount)} продукта
    </div>
  );
}

function heatClass(missing: number, max: number) {
  if (!missing) return 'h0';
  const ratio = missing / Math.max(1, max);
  return ratio > 0.5 ? 'h3' : ratio > 0.15 ? 'h2' : 'h1';
}

function csvCell(value: unknown) {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function MissingProductsPage() {
  const [suppliers, setSuppliers] = useState<MissingSupplier[]>([]);
  const [unavailableReasons, setUnavailableReasons] = useState<string[]>([]);
  const [supplier, setSupplier] = useState<SupplierKey | ''>('');
  const [categories, setCategories] = useState<SupplierCategory[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [loadingSuppliers, setLoadingSuppliers] = useState(true);
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [categoriesError, setCategoriesError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<MissingProductsScanResult | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportSuccess, setExportSuccess] = useState<{ filename: string; summary: MissingProductsExportSummary | null } | null>(null);
  const [productSearch, setProductSearch] = useState('');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [feed, setFeed] = useState<FeedInfo | null>(null);
  const [overview, setOverview] = useState<MissingOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewOnlyMissing, setOverviewOnlyMissing] = useState(true);
  const [gone, setGone] = useState<GoneReport | null>(null);
  const [goneLoading, setGoneLoading] = useState(false);
  const [goneSelected, setGoneSelected] = useState<Set<string>>(() => new Set());
  const [goneConfirm, setGoneConfirm] = useState(false);
  const [goneMessage, setGoneMessage] = useState('');
  const [goneError, setGoneError] = useState('');
  const [goneProgress, setGoneProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    getMissingSuppliers()
      .then((data) => {
        const available = data.suppliers.filter((item) => item.available);
        setSuppliers(available);
        setUnavailableReasons(data.suppliers.filter((item) => !item.available && item.unavailableReason).map((item) => item.unavailableReason as string));
        if (available[0]) setSupplier(available[0].key);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Доставчиците не можаха да се заредят.'))
      .finally(() => setLoadingSuppliers(false));
  }, []);

  useEffect(() => {
    if (!supplier) return;
    setLoadingCategories(true);
    setCategories([]);
    setCategoryId('');
    setResult(null);
    setSelectedRows(new Set());
    setFilter('all');
    setProductSearch('');
    setPage(1);
    setExportSuccess(null);
    setExportError('');
    setError('');
    setCategoriesError('');
    setFeed(null);
    setOverview(null);
    setGone(null);
    setGoneSelected(new Set());
    setGoneMessage('');
    setGoneError('');
    getMissingCategories(supplier)
      .then((data) => {
        setCategories(data.categories);
        setFeed(data.feed || null);
      })
      .catch((err) => setCategoriesError(err instanceof Error ? err.message : 'Категориите не можаха да се заредят.'))
      .finally(() => setLoadingCategories(false));
  }, [supplier]);

  const selectedCategory = useMemo(
    () => categories.find((category) => category.id === categoryId) || null,
    [categories, categoryId],
  );

  const selectedSupplier = useMemo(
    () => suppliers.find((item) => item.key === supplier) || null,
    [suppliers, supplier],
  );

  const supplierOptions = useMemo(
    () => suppliers.map((item) => ({ value: item.key, label: item.name })),
    [suppliers],
  );

  const categoryOptions = useMemo<ComboboxOption[]>(
    () =>
      categories.map((category) => {
        const secondaryParts: string[] = [];
        if (category.hasParent) secondaryParts.push(category.parentPath);
        if (category.hasTranslation) secondaryParts.push(category.originalName);
        return {
          value: category.id,
          primary: category.displayName,
          secondary: secondaryParts.join(' · ') || undefined,
          meta: `${fmt(category.productCount)} продукта`,
          searchText: [
            category.displayName,
            category.originalName,
            category.originalPath,
            category.parentPath,
            category.parentPathOriginal,
          ]
            .filter(Boolean)
            .join(' '),
        };
      }),
    [categories],
  );

  const categoryState: 'idle' | 'loading' | 'error' | 'empty' = loadingCategories
    ? 'loading'
    : categoriesError
      ? 'error'
      : !categories.length && supplier
        ? 'empty'
        : 'idle';

  useEffect(() => {
    setResult(null);
    setSelectedRows(new Set());
    setDetailsId(null);
    setFilter('all');
    setProductSearch('');
    setPage(1);
    setExportSuccess(null);
    setExportError('');
  }, [categoryId]);

  async function onScan(targetCategoryId: string = categoryId) {
    if (!supplier || !targetCategoryId) return;
    setScanning(true);
    setError('');
    setResult(null);
    setDetailsId(null);
    setSelectedRows(new Set());
    setFilter('all');
    setProductSearch('');
    setPage(1);
    setExportSuccess(null);
    setExportError('');
    try {
      const data = await scanMissingProducts(supplier, targetCategoryId);
      setResult(data);
      if (data.feed) setFeed(data.feed);
      window.setTimeout(() => document.getElementById('scan-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Проверката не бе изпълнена.');
    } finally {
      setScanning(false);
    }
  }

  async function onOverview() {
    if (!supplier) return;
    setOverviewLoading(true);
    setError('');
    try {
      const data = await getMissingOverview(supplier);
      setOverview(data);
      if (data.feed) setFeed(data.feed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Прегледът по категории не бе изпълнен.');
    } finally {
      setOverviewLoading(false);
    }
  }

  function reviewCategory(id: string) {
    setCategoryId(id);
    void onScan(id);
  }

  async function onGoneReport(fresh = false) {
    if (!supplier) return;
    setGoneLoading(true);
    setGoneError('');
    setGoneMessage('');
    setGoneSelected(new Set());
    try {
      setGone(await getGoneFromFeed(supplier, fresh));
    } catch (err) {
      setGoneError(err instanceof Error ? err.message : 'Отчетът не бе изпълнен.');
    } finally {
      setGoneLoading(false);
    }
  }

  async function onDraftGone() {
    if (!supplier || !goneSelected.size) return;
    setGoneConfirm(false);
    const ids = Array.from(goneSelected);
    const totals = { drafted: 0, skipped: 0, failed: 0 };
    setGoneError('');
    setGoneProgress({ done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += GONE_BATCH) {
        const result = await draftGoneProducts(supplier, ids.slice(i, i + GONE_BATCH));
        totals.drafted += result.counts.drafted;
        totals.skipped += result.counts.skipped;
        totals.failed += result.counts.failed;
        setGoneProgress({ done: Math.min(ids.length, i + GONE_BATCH), total: ids.length });
        if (result.counts.failed) break;
      }
    } catch (err) {
      setGoneError(err instanceof Error ? err.message : 'Операцията бе спряна.');
    } finally {
      setGoneProgress(null);
      setGoneMessage(`${fmt(totals.drafted)} продукта са направени чернови · ${fmt(totals.skipped)} пропуснати · ${fmt(totals.failed)} грешки.`);
      await onGoneReport(true);
    }
  }

  function exportGoneCsv() {
    if (!gone) return;
    const header = ['productId', 'title', 'status', 'skus', 'reason', 'suppliers'];
    const lines = gone.products.map((p) => [p.productId, p.title, p.status, p.skus.join(' '), p.reasons.join(' '), p.suppliers.join(' ')].map(csvCell).join(','));
    downloadBlob(new Blob(['\uFEFF' + [header.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' }), `not-in-feed-${gone.vendor.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  const overviewRows = useMemo(() => {
    if (!overview) return [];
    return overview.categories.filter((c) => !overviewOnlyMissing || c.missing > 0);
  }, [overview, overviewOnlyMissing]);
  const overviewMax = overviewRows.reduce((max, c) => Math.max(max, c.missing), 0);
  const goneActive = useMemo(() => gone?.products.filter((p) => p.status === 'ACTIVE') || [], [gone]);

  function toggleSelected(id: string) {
    const row = result?.missingProducts.find((item) => item.id === id);
    if (!row?.importable) return;
    setSelectedRows((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const counts = useMemo(() => {
    const rows = result?.missingProducts || [];
    let ready = 0;
    let notes = 0;
    let blocked = 0;
    for (const row of rows) {
      const status = exportStatus(row);
      if (status === 'ready') ready += 1;
      else if (status === 'notes') notes += 1;
      else blocked += 1;
    }
    return {
      total: rows.length,
      ready,
      notes,
      blocked,
      importable: rows.filter((row) => row.importable).length,
      zeroStock: rows.filter((row) => row.importable && isZeroStock(row)).length,
    };
  }, [result]);

  const selectedZeroStock = useMemo(() => {
    if (!result) return 0;
    return result.missingProducts.filter((row) => selectedRows.has(row.id) && isZeroStock(row)).length;
  }, [result, selectedRows]);

  const visibleRows = useMemo(() => {
    let rows = result?.missingProducts || [];
    if (filter === 'selected') rows = rows.filter((row) => selectedRows.has(row.id));
    else if (filter === 'ready') rows = rows.filter((row) => exportStatus(row) === 'ready');
    else if (filter === 'notes') rows = rows.filter((row) => exportStatus(row) === 'notes');
    else if (filter === 'blocked') rows = rows.filter((row) => exportStatus(row) === 'blocked');
    else if (filter === 'zeroStock') rows = rows.filter(isZeroStock);

    const q = productSearch.trim().toLocaleLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      [row.supplierSku, row.title].some((value) => String(value || '').toLocaleLowerCase().includes(q)),
    );
  }, [filter, productSearch, result, selectedRows]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStart = visibleRows.length ? (currentPage - 1) * pageSize : 0;
  const pageRows = visibleRows.slice(pageStart, pageStart + pageSize);
  const pageEnd = pageStart + pageRows.length;

  useEffect(() => {
    setPage(1);
  }, [filter, productSearch, pageSize]);

  function updatePage(nextPage: number) {
    setPage(Math.max(1, Math.min(totalPages, nextPage)));
  }

  function selectAllExportable() {
    if (!result) return;
    setSelectedRows(new Set(result.missingProducts.filter((row) => row.importable).map((row) => row.id)));
  }

  async function onExport() {
    if (!supplier || !categoryId || !selectedRows.size) return;
    setExporting(true);
    setExportError('');
    setExportSuccess(null);
    try {
      const data = await exportMissingProducts(supplier, categoryId, Array.from(selectedRows));
      downloadBlob(data.blob, data.filename);
      setExportSuccess({ filename: data.filename, summary: data.summary });
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'CSV файлът не можа да бъде генериран.');
    } finally {
      setExporting(false);
    }
  }

  const detailsRow = useMemo(
    () => result?.missingProducts.find((row) => row.id === detailsId) || null,
    [result, detailsId],
  );

  const selectedCount = selectedRows.size;

  return (
    <DashboardLayout
      active="missing"
      eyebrow="Каталог"
      title="Липсващи продукти"
      subtitle="Проверете кои продукти от доставчиците липсват в Shopify. Този екран е само за преглед и не прави промени."
      wide
    >
      <section className="panel missing-workflow">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Проверка</p>
            <h2>Проверка по категория</h2>
          </div>
          <span className="mode-pill preview">CSV без Shopify промени</span>
        </div>

        <div className="form-grid">
          <div className="field">
            <span>Доставчик</span>
            <Select<SupplierKey>
              value={supplier}
              options={supplierOptions}
              loading={loadingSuppliers}
              disabled={scanning || !supplierOptions.length}
              placeholder={loadingSuppliers ? 'Зареждане…' : 'Изберете доставчик'}
              ariaLabel="Доставчик"
              onChange={setSupplier}
            />
            <FeedChip feed={feed} />
          </div>

          <div className="field">
            <span>Категория</span>
            <Combobox
              value={categoryId}
              options={categoryOptions}
              disabled={scanning || !supplier}
              state={categoryState}
              placeholder="Изберете категория"
              searchPlaceholder="Търсене по име (BG или оригинал)…"
              loadingMessage="Категориите се зареждат…"
              emptyMessage="Няма налични категории за този доставчик."
              errorMessage={categoriesError || 'Категориите не можаха да се заредят.'}
              noResultsMessage="Няма съвпадения."
              ariaLabel="Категория"
              onChange={setCategoryId}
            />
          </div>
        </div>

        {selectedSupplier && selectedSupplier.priceMultiplier ? (
          <p className="pricing-note">
            <span className="pricing-note-ico" aria-hidden="true">€</span>
            „Shopify цена“ се изчислява по правило:{' '}
            <strong>доставна цена × {nf.format(selectedSupplier.priceMultiplier)}</strong>
            <span className="pricing-note-markup"> (надценка {Math.round((selectedSupplier.priceMultiplier - 1) * 100)}%)</span>
          </p>
        ) : null}

        {loadingCategories ? <Progress text="Зареждат се категориите от XML фийда…" /> : null}
        {selectedCategory ? (
          <div className="info-callout">
            <strong>{fmt(selectedCategory.productCount)} продукта</strong> ще бъдат проверени в тази категория.
            {selectedCategory.productCount >= 500 ? ' Проверката може да отнеме около 20–30 секунди.' : ''}
          </div>
        ) : null}
        {scanning ? <Progress text="Проверката се изпълнява. Shopify се чете без промени…" /> : null}
        {overviewLoading ? <Progress text="Сравняват се всички продукти на доставчика с Shopify…" /> : null}
        {error ? <div className="notice error">{error}</div> : null}
        {categoriesError && !loadingCategories ? <div className="notice error">{categoriesError}</div> : null}
        {!loadingSuppliers && !suppliers.length ? (
          <div className="notice warning">
            Няма доставчик с достъпен фийд в текущата среда.
            {unavailableReasons.map((reason) => <div key={reason}>{reason}</div>)}
          </div>
        ) : null}

        <div className="action-row">
          <Button variant="primary" disabled={!supplier || !categoryId || scanning || loadingCategories} onClick={() => void onScan()}>
            Провери категорията
          </Button>
          <Button variant="secondary" disabled={!supplier || overviewLoading || scanning || loadingCategories} onClick={() => void onOverview()}>
            {overviewLoading ? 'Проверка на всички…' : 'Провери всички категории'}
          </Button>
          <p>Само четене. CSV файлът подготвя продуктите като чернови.</p>
        </div>
      </section>


      {overview ? (
        <section className="panel overview-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Всички категории</p>
              <h2>{overview.supplierName} · къде има липсващи продукти</h2>
            </div>
            <span className="mode-pill preview">{fmt(overview.totals.categoriesWithMissing)} от {fmt(overview.totals.categories)} категории</span>
          </div>
          <div className="overview-tiles">
            <div className="overview-tile is-warn">
              <span>Липсват в Shopify</span>
              <strong>{fmt(overview.totals.missing)}</strong>
              <small>{fmt(overview.totals.missingInStock)} с наличност при доставчика</small>
            </div>
            <div className="overview-tile is-ok">
              <span>Вече в Shopify</span>
              <strong>{fmt(overview.totals.alreadyInShopify)}</strong>
              <small>
                {(Object.keys(matchLabel) as MatchKind[])
                  .filter((kind) => overview.totals.matchBreakdown[kind])
                  .map((kind) => `${fmt(overview.totals.matchBreakdown[kind])} по ${matchLabel[kind]}`)
                  .join(' · ')}
              </small>
            </div>
            <div className="overview-tile is-err">
              <span>Блокирани</span>
              <strong>{fmt(overview.totals.blocked)}</strong>
              <small>липсващи без цена или заглавие</small>
            </div>
            {overview.totals.otherVendor ? (
              <div className="overview-tile is-info">
                <span>При друг доставчик</span>
                <strong>{fmt(overview.totals.otherVendor)}</strong>
                <small>кодът съществува под друг vendor — проверете ръчно</small>
              </div>
            ) : null}
          </div>
          <div className="overview-toolbar">
            <label className="check-inline">
              <input type="checkbox" checked={overviewOnlyMissing} onChange={(e) => setOverviewOnlyMissing(e.target.checked)} />
              Само категории с липсващи
            </label>
            <span className="small-muted">Проверено {ago(overview.generatedAt)} · {fmt(overview.totals.shopifyVariants)} Shopify варианта</span>
          </div>
          <div className="table-wrap missing-table-wrap overview-table-wrap">
            <table className="missing-table overview-table">
              <thead>
                <tr>
                  <th>Категория</th>
                  <th className="num">Във фийда</th>
                  <th className="num">В Shopify</th>
                  <th className="num">Липсват</th>
                  <th className="num">С наличност</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {overviewRows.map((c) => (
                  <tr key={c.id} className={categoryId === c.id ? 'is-active' : ''}>
                    <td className="overview-cat">
                      <strong>{c.displayName}</strong>
                      {c.displayName !== c.originalName || c.parentPath ? (
                        <small>{[c.parentPath, c.displayName !== c.originalName ? c.originalName : ''].filter(Boolean).join(' · ')}</small>
                      ) : null}
                    </td>
                    <td className="num">{fmt(c.total)}</td>
                    <td className="num">{fmt(c.present)}</td>
                    <td className="num"><span className={`heat ${heatClass(c.missing, overviewMax)}`}>{fmt(c.missing)}</span></td>
                    <td className="num">{c.missing ? fmt(c.missingInStock) : '—'}</td>
                    <td className="col-details">
                      {c.missing && c.scannable ? (
                        <button type="button" className="details-link" disabled={scanning} onClick={() => reviewCategory(c.id)}>
                          Прегледай <span aria-hidden="true">→</span>
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!overviewRows.length ? (
                  <tr><td className="empty-cell" colSpan={6}><strong>Няма липсващи продукти</strong><span>Всички продукти на доставчика вече са в Shopify.</span></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {result ? (
        <section className="panel result-panel is-success" id="scan-result">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Резултат</p>
              <h2>
                {result.supplierName} · {result.category.displayName || result.category.name}
              </h2>
              {result.category.hasTranslation ? (
                <p className="result-sub">{result.category.originalName}</p>
              ) : null}
            </div>
            <span className="status success">Проверката приключи успешно</span>
          </div>
          <p className="result-summary">Проверката приключи успешно. Не са направени промени в Shopify.</p>
          <div className="stat-row missing-stats">
            <div className="stat">
              <span className="stat-label">В категорията</span>
              <strong className="stat-value">{fmt(result.totals.supplierProducts)}</strong>
            </div>
            <div className="stat">
              <span className="stat-label">Вече в Shopify</span>
              <strong className="stat-value">{fmt(result.totals.alreadyInShopify)}</strong>
            </div>
            <div className="stat">
              <span className="stat-label">Липсват</span>
              <strong className="stat-value">{fmt(result.totals.missing)}</strong>
            </div>
            <div className="stat">
              <span className="stat-label">Невалидни</span>
              <strong className="stat-value">{fmt(result.totals.invalid)}</strong>
            </div>
            <div className="stat">
              <span className="stat-label">Дублирани кодове</span>
              <strong className="stat-value">{fmt(result.totals.duplicateCodes)}</strong>
            </div>
          </div>
          {result.warnings.length ? <div className="notice warning">{result.warnings.join(' ')}</div> : null}
          {result.totals.matchBreakdown ? (
            <p className="match-line">
              Намерени в Shopify по:{' '}
              {(Object.keys(matchLabel) as MatchKind[])
                .filter((kind) => result.totals.matchBreakdown?.[kind])
                .map((kind) => (
                  <span key={kind} className={`match-pill is-${kind}`}>{matchLabel[kind]} · {fmt(result.totals.matchBreakdown?.[kind])}</span>
                ))}
              {result.totals.otherVendor ? <span className="match-pill is-other">друг доставчик · {fmt(result.totals.otherVendor)}</span> : null}
            </p>
          ) : null}
          {result.reviewMatches?.length ? (
            <details className="match-review">
              <summary>
                Съвпадения за проверка ({fmt(result.reviewMatches.length)}) — стар SKU, баркод или друг доставчик
              </summary>
              <div className="table-wrap">
                <table className="missing-table">
                  <thead>
                    <tr><th>Продукт</th><th>SKU във фийда</th><th>Намерен по</th><th>Shopify</th><th /></tr>
                  </thead>
                  <tbody>
                    {result.reviewMatches.map((row) => (
                      <tr key={row.id}>
                        <td className="missing-title">{row.title || '—'}</td>
                        <td className="cell-supplier">{row.supplierSku}</td>
                        <td>
                          <span className={`match-pill is-${row.otherVendor ? 'other' : row.matchKind}`}>
                            {row.otherVendor ? `друг доставчик · ${row.shopifyVendor}` : matchLabel[row.matchKind]}
                          </span>
                        </td>
                        <td><span className="cell-supplier">{row.shopifySku || '—'}</span><small className="inv-cell-detail">{row.shopifyTitle}</small></td>
                        <td className="col-details">
                          {row.matchKind === 'legacy-sku' && !row.otherVendor ? (
                            <button type="button" className="details-link" onClick={() => navigate('/sku-migration')}>Към Промяна на SKU →</button>
                          ) : row.matchKind === 'barcode' ? <span className="small-muted">проверете ръчно</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ) : null}
        </section>
      ) : null}

      {result ? (
        <section className="workspace">
          <div className="workspace-head">
            <div>
              <p className="eyebrow">Преглед</p>
              <h2>Липсващи продукти <span className="workspace-count">{fmt(counts.total)} намерени</span></h2>
            </div>
          </div>

          <div className="review-toolbar">
            <div className="filter-row" aria-label="Филтри по статус">
              {([
                ['all', `Всички (${fmt(counts.total)})`],
                ['ready', `Готови (${fmt(counts.ready)})`],
                ['notes', `Със забележки (${fmt(counts.notes)})`],
                ['blocked', `Блокирани (${fmt(counts.blocked)})`],
              ] as const).map(([key, label]) => (
                <button
                  className={`filter-pill ${filter === key ? 'active' : ''}`}
                  type="button"
                  key={key}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
              {counts.zeroStock ? (
                <>
                  <span className="filter-divider" aria-hidden="true" />
                  <button
                    className={`filter-pill is-subtle ${filter === 'zeroStock' ? 'active' : ''}`}
                    type="button"
                    onClick={() => setFilter(filter === 'zeroStock' ? 'all' : 'zeroStock')}
                    title="Продукти с наличност 0"
                  >
                    Без наличност ({fmt(counts.zeroStock)})
                  </button>
                </>
              ) : null}
            </div>

            <div className="review-toolbar-right">
              <div className="review-search">
                <input
                  type="search"
                  aria-label="Търсене по код или име"
                  value={productSearch}
                  onChange={(event) => setProductSearch(event.target.value)}
                  placeholder="Търсене по код или име на продукт"
                />
              </div>
              <div className="review-page-size">
                <Select<string>
                  value={String(pageSize)}
                  options={[
                    { value: '25', label: '25 реда' },
                    { value: '50', label: '50 реда' },
                    { value: '100', label: '100 реда' },
                  ]}
                  ariaLabel="Редове на страница"
                  onChange={(value) => setPageSize(Number(value))}
                />
              </div>
            </div>
          </div>

          <div className="selection-bar">
            <div className="selection-info">
              <strong>
                {selectedCount ? `${fmt(selectedCount)} продукта маркирани за експорт` : 'Няма маркирани продукти за експорт'}
              </strong>
              {selectedCount && filter !== 'selected' ? (
                <button className="link-btn" type="button" onClick={() => setFilter('selected')}>
                  Покажи маркираните
                </button>
              ) : null}
              {filter === 'selected' ? (
                <button className="link-btn" type="button" onClick={() => setFilter('all')}>
                  Покажи всички
                </button>
              ) : null}
              {selectedZeroStock ? (
                <span className="selection-note">включително {fmt(selectedZeroStock)} без наличност (Shopify чернови)</span>
              ) : null}
            </div>
            <div className="selection-actions">
              <Button variant="ghost" size="sm" disabled={!counts.importable} onClick={selectAllExportable}>
                Маркирай всички за експорт
              </Button>
              <Button variant="ghost" size="sm" disabled={!selectedCount} onClick={() => setSelectedRows(new Set())}>
                Изчисти
              </Button>
              <Button variant="primary" size="sm" disabled={!selectedCount || exporting} onClick={onExport}>
                {exporting ? 'Генериране…' : selectedCount ? `Генерирай CSV за ${fmt(selectedCount)} продукта` : 'Генерирай CSV'}
              </Button>
            </div>
          </div>

          {exportSuccess ? (
            <div className="notice success">
              CSV файлът е генериран: {exportSuccess.filename}. Експортирани продукти: {fmt(exportSuccess.summary?.exported || 0)}, изключени: {fmt(exportSuccess.summary?.excluded || 0)}.
            </div>
          ) : null}
          {exportError ? <div className="notice error">{exportError}</div> : null}

          <div className="table-wrap missing-table-wrap">
            <table className="missing-table">
              <thead>
                <tr>
                  <th className="col-check" />
                  <th className="col-code">Код</th>
                  <th className="col-title">Продукт</th>
                  <th className="col-cat">Категория</th>
                  <th className="num col-price">Доставна цена</th>
                  <th className="num col-price">Shopify цена</th>
                  <th className="col-stock">Наличност</th>
                  <th className="col-status">Статус</th>
                  <th className="col-details" />
                </tr>
              </thead>
              <tbody>
                {pageRows.length ? (
                  pageRows.map((row) => {
                    const status: ExportStatus = exportStatus(row);
                    const zeroStock = isZeroStock(row);
                    const stockText = row.stock || row.availability || '—';
                    const isActive = detailsId === row.id;
                    return (
                      <tr key={row.id} className={[status === 'blocked' ? 'is-blocked' : '', isActive ? 'is-active' : ''].filter(Boolean).join(' ')}>
                        <td className="col-check">
                          <input
                            type="checkbox"
                            aria-label={`Маркирай ${row.supplierSku}`}
                            checked={selectedRows.has(row.id)}
                            disabled={!row.importable}
                            onChange={() => toggleSelected(row.id)}
                          />
                        </td>
                        <td className="cell-supplier col-code">{row.supplierSku}</td>
                        <td className="missing-title col-title" title={row.title || undefined}>{row.title || '—'}</td>
                        <td className="col-cat" title={row.category || undefined}>{row.categoryDisplay || row.category || '—'}</td>
                        <td className="num col-price">{formatPrice(row.supplierPrice)}</td>
                        <td className="num col-price">{formatPrice(row.shopifyPrice)}</td>
                        <td className={`col-stock${zeroStock ? ' is-zero' : ''}`}>{stockText}</td>
                        <td className="col-status">
                          <span className={`status-pill ${status}`}>{statusLabel[status]}</span>
                        </td>
                        <td className="col-details">
                          <button
                            type="button"
                            className={`details-link${isActive ? ' is-active' : ''}`}
                            onClick={() => setDetailsId(isActive ? null : row.id)}
                          >
                            Детайли <span aria-hidden="true">→</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td className="empty-cell" colSpan={9}>
                      <strong>{result.missingProducts.length ? 'Няма редове за този филтър' : 'Няма липсващи продукти'}</strong>
                      <span>{result.missingProducts.length ? 'Сменете филтъра, за да видите останалите продукти.' : 'Всички продукти от избраната категория вече са открити в Shopify.'}</span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="pagination-row">
            <span>
              {visibleRows.length ? `${fmt(pageStart + 1)}–${fmt(pageEnd)} от ${fmt(visibleRows.length)}` : `0 от ${fmt(visibleRows.length)}`}
            </span>
            <div className="pagination-actions">
              <Button variant="ghost" size="sm" disabled={currentPage <= 1} onClick={() => updatePage(currentPage - 1)}>
                Назад
              </Button>
              <span>Страница {fmt(currentPage)} от {fmt(totalPages)}</span>
              <Button variant="ghost" size="sm" disabled={currentPage >= totalPages} onClick={() => updatePage(currentPage + 1)}>
                Напред
              </Button>
            </div>
          </div>
        </section>
      ) : overview ? null : (
        <section className="panel idle-panel">
          <div className="idle-hint">
            <div className="idle-ico" aria-hidden="true">
              i
            </div>
            <div>
              <p className="idle-title">Започнете с „Провери всички категории“</p>
              <p className="idle-body">Ще видите в кои категории има липсващи продукти и колко от тях са в наличност. След това отворете категория за преглед и CSV експорт.</p>
            </div>
          </div>
        </section>
      )}

      <section className="panel gone-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Обратна проверка</p>
            <h2>В Shopify, но вече не във фийда</h2>
          </div>
          <div className="row-actions">
            {gone ? <Button size="sm" variant="ghost" onClick={exportGoneCsv} disabled={!gone.products.length}>Експорт CSV</Button> : null}
            <Button size="sm" variant="secondary" disabled={!supplier || goneLoading || !!goneProgress} onClick={() => void onGoneReport(Boolean(gone))}>
              {goneLoading ? 'Проверка…' : gone ? 'Обнови' : 'Покажи продуктите'}
            </Button>
          </div>
        </div>
        <p className="inv-help">
          Продукти с vendor „{selectedSupplier?.vendor || '—'}“, чиито SKU, баркод и записана идентичност не съществуват в нито един фийд на този vendor
          {gone ? ` (${gone.feedsChecked.map((f) => `${f.name}: ${fmt(f.productCount)}`).join(', ')})` : ''}. Може да са спрени от доставчика — или добавени ръчно, затова прегледайте преди действие.
        </p>
        {goneLoading ? <Progress text="Сравняват се Shopify продуктите с фийдовете…" /> : null}
        {goneProgress ? <Progress percent={Math.round(goneProgress.done / goneProgress.total * 100)} text={`Правят се чернови: ${fmt(goneProgress.done)} от ${fmt(goneProgress.total)}…`} /> : null}
        {goneError ? <div className="notice error">{goneError}</div> : null}
        {goneMessage ? <div className="notice success">{goneMessage}</div> : null}
        {gone?.blocked ? <div className="notice warning">{gone.blockedReason}</div> : null}
        {gone ? (
          <>
            <div className="selection-bar">
              <div className="selection-info">
                <strong>{fmt(gone.products.length)} продукта · {fmt(gone.active)} активни</strong>
                <span className="selection-note">от {fmt(gone.vendorProducts)} продукта с vendor {gone.vendor}</span>
              </div>
              <div className="selection-actions">
                <Button variant="ghost" size="sm" disabled={!goneActive.length || gone.blocked} onClick={() => setGoneSelected(new Set(goneActive.map((p) => p.productId)))}>
                  Маркирай всички активни
                </Button>
                <Button variant="ghost" size="sm" disabled={!goneSelected.size} onClick={() => setGoneSelected(new Set())}>Изчисти</Button>
                <Button variant="primary" size="sm" disabled={!goneSelected.size || gone.blocked || !!goneProgress} onClick={() => setGoneConfirm(true)}>
                  {goneSelected.size ? `Направи ${fmt(goneSelected.size)} чернови` : 'Направи чернови'}
                </Button>
              </div>
            </div>
            <div className="table-wrap missing-table-wrap">
              <table className="missing-table">
                <thead>
                  <tr><th className="col-check" /><th>Продукт</th><th>SKU</th><th>Статус</th><th>Причина</th></tr>
                </thead>
                <tbody>
                  {gone.products.slice(0, 500).map((p) => (
                    <tr key={p.productId}>
                      <td className="col-check">
                        <input
                          type="checkbox"
                          aria-label={`Маркирай ${p.title}`}
                          disabled={p.status !== 'ACTIVE' || gone.blocked}
                          checked={goneSelected.has(p.productId)}
                          onChange={() => setGoneSelected((current) => {
                            const next = new Set(current);
                            if (next.has(p.productId)) next.delete(p.productId); else next.add(p.productId);
                            return next;
                          })}
                        />
                      </td>
                      <td className="missing-title" title={p.title}>{p.title}</td>
                      <td className="cell-supplier">{p.skus.slice(0, 2).join(', ') || '—'}{p.skus.length > 2 ? ` +${p.skus.length - 2}` : ''}</td>
                      <td><span className={`status-pill ${p.status === 'ACTIVE' ? 'notes' : 'ready'}`}>{p.status === 'ACTIVE' ? 'Активен' : p.status === 'DRAFT' ? 'Чернова' : p.status}</span></td>
                      <td className="small-muted">{p.reasons.map((r) => goneReason[r] || r).join(' · ')}</td>
                    </tr>
                  ))}
                  {!gone.products.length ? <tr><td className="empty-cell" colSpan={5}><strong>Няма такива продукти</strong><span>Всички продукти на този vendor присъстват във фийда.</span></td></tr> : null}
                </tbody>
              </table>
            </div>
            {gone.products.length > 500 ? <p className="inv-help">Показани са първите 500. Пълният списък е в CSV експорта.</p> : null}
          </>
        ) : null}
      </section>

      {goneConfirm ? (
        <div className="modal-overlay">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="gone-confirm-title">
            <h3 id="gone-confirm-title">Направи {fmt(goneSelected.size)} продукта чернови?</h3>
            <p>Продуктите ще бъдат скрити от магазина (статус „Чернова“). Нищо не се изтрива и можете да ги активирате отново от Shopify.</p>
            <p className="inv-help">Преди всяка партида сървърът проверява отново, че продуктът все още липсва във фийда и е активен. Партиди по {GONE_BATCH}.</p>
            <div className="modal-actions">
              <Button onClick={() => setGoneConfirm(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => void onDraftGone()}>Потвърди</Button>
            </div>
          </div>
        </div>
      ) : null}

      <ProductDrawer row={detailsRow} onClose={() => setDetailsId(null)} />
    </DashboardLayout>
  );
}
