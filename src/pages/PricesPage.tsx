import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Select } from '../components/ui/Select';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, CheckIcon, DownloadIcon, PercentIcon, RefreshIcon, SearchIcon, SparkIcon, TagIcon, TrendUpIcon } from '../components/ui/Icons';
import { addJournal, analyzePrices, applyPriceBatch, getPriceSuppliers, previewPrices, rollbackPriceBatch, type ApplyBatchItem, type CompareOpInput, type PriceAnalysis, type RollbackBatchItem, type SellingOpInput } from '../lib/api';
import { downloadBlob, eur, fmt, nf } from '../lib/format';
import type { PriceApplyItemResult, PricePreview, PriceRow, PriceSupplierInfo, SupplierKey } from '../lib/types';

type Scenario = 'promo' | 'regular' | 'markup' | 'custom';
type SellType = 'keep' | 'source' | 'multiplier';
type CmpType = 'keep' | 'clear' | 'source' | 'multiplier';
type Filter = 'change' | 'up' | 'down' | 'already' | 'problem' | 'all';
type ApplyState = { kind: 'apply' | 'rollback'; total: number; processed: number; success: number; skipped: number; failed: number; running: boolean };

const reasonText: Record<string, string> = {
  'duplicate-shopify-sku': 'Два продукта в Shopify с този SKU', 'duplicate-feed-sku': 'Два продукта във фийда с този SKU', 'vendor-mismatch': 'SKU е при друг vendor',
  'invalid-wholesale': 'Невалидна доставна цена', 'no-shopify-match': 'Няма го в Shopify', 'changed-after-preview': 'Цената е сменена междувременно',
  'not-in-feed': 'Вече не е във фийда', 'variant-missing': 'Продуктът липсва', 'variant-missing-or-mismatch': 'Продуктът липсва или не съвпада', 'changed-after-job': 'Сменена след актуализацията',
};

const parseNum = (raw: string) => { const n = Number.parseFloat(raw.trim().replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const mult = (n: number) => `×${nf.format(Math.round(n * 1000) / 1000)}`;
const changePct = (from: number | null, to: number | null | undefined) => (from && to != null ? (to - from) / from : null);

const SCENARIOS: Array<{ key: Scenario; icon: ReactNode; title: string; text: string }> = [
  { key: 'promo', icon: <PercentIcon />, title: 'Промоция', text: 'Зачеркната редовна цена и намалена продажна цена.' },
  { key: 'regular', icon: <TagIcon />, title: 'Спри промоцията', text: 'Една редовна цена, без зачеркната.' },
  { key: 'markup', icon: <TrendUpIcon />, title: 'Нова надценка', text: 'Сменя само продажната цена. Зачеркнатата не се пипа.' },
  { key: 'custom', icon: <SparkIcon />, title: 'Разширено', text: 'Всяка цена поотделно — пълен контрол.' },
];

export function PricesPage() {
  const [supplier, setSupplier] = useState<PriceSupplierInfo | null>(null);
  const [analysis, setAnalysis] = useState<PriceAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState('');
  const [scenario, setScenario] = useState<Scenario>('promo');
  const [base, setBase] = useState('2.50');
  const [sale, setSale] = useState('2.00');
  const [sellType, setSellType] = useState<SellType>('multiplier');
  const [sellMult, setSellMult] = useState('2.50');
  const [cmpType, setCmpType] = useState<CmpType>('keep');
  const [cmpMult, setCmpMult] = useState('3.00');
  const [example, setExample] = useState('100');
  const [preview, setPreview] = useState<PricePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<Filter>('change');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applyState, setApplyState] = useState<ApplyState | null>(null);
  const [results, setResults] = useState<PriceApplyItemResult[]>([]);
  const abortRef = useRef(false);

  useEffect(() => {
    getPriceSuppliers()
      .then((data) => {
        const s = data.suppliers[0] || null;
        setSupplier(s);
        if (s) {
          analyzePrices(s.key as SupplierKey)
            .then((a) => {
              setAnalysis(a);
              const c = a.compare[0];
              const sl = a.selling[0];
              if (c && sl && a.withCompare / Math.max(1, a.matched) > 0.5) { setBase(c.value.toFixed(2)); setSale(sl.value.toFixed(2)); }
            })
            .catch((err) => setAnalysisError(err instanceof Error ? err.message : 'Анализът не се зареди.'));
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Доставчикът не се зареди.'));
  }, []);

  // Scenario → the two backend operations (always computed from wholesale on the server).
  const plan = useMemo(() => {
    const b = parseNum(base);
    if (scenario === 'promo') {
      const sell = parseNum(sale);
      if (b == null || sell == null || sell >= b) return null;
      return { selling: { operation: 'multiplier', multiplier: sell } as SellingOpInput, compare: { operation: 'multiplier', multiplier: b } as CompareOpInput, sellMul: sell, cmpMul: b as number | null, clearCompare: false };
    }
    if (scenario === 'regular' || scenario === 'markup') {
      if (b == null) return null;
      return { selling: { operation: 'multiplier', multiplier: b } as SellingOpInput, compare: { operation: scenario === 'regular' ? 'clear' : 'keep' } as CompareOpInput, sellMul: b, cmpMul: null, clearCompare: scenario === 'regular' };
    }
    const sm = sellType === 'multiplier' ? parseNum(sellMult) : sellType === 'source' ? 1 : null;
    const cm = cmpType === 'multiplier' ? parseNum(cmpMult) : cmpType === 'source' ? 1 : null;
    if (sellType === 'multiplier' && sm == null) return null;
    if (cmpType === 'multiplier' && cm == null) return null;
    if (sellType === 'keep' && cmpType === 'keep') return null;
    return {
      selling: (sellType === 'multiplier' ? { operation: 'multiplier', multiplier: sm } : { operation: sellType }) as SellingOpInput,
      compare: (cmpType === 'multiplier' ? { operation: 'multiplier', multiplier: cm } : { operation: cmpType }) as CompareOpInput,
      sellMul: sm, cmpMul: cm, clearCompare: cmpType === 'clear',
    };
  }, [scenario, base, sale, sellType, sellMult, cmpType, cmpMult]);

  useEffect(() => { setPreview(null); setSelected(new Set()); setApplyState(null); setResults([]); setError(''); }, [scenario, base, sale, sellType, sellMult, cmpType, cmpMult]);

  const promoOff = (() => { const b = parseNum(base); const sl = parseNum(sale); return b && sl && sl < b ? Math.round((1 - sl / b) * 1000) / 10 : null; })();
  const ex = parseNum(example) ?? 100;
  const exSell = plan?.sellMul != null ? r2(ex * plan.sellMul) : null;
  const exCmp = plan?.cmpMul != null ? r2(ex * plan.cmpMul) : null;
  const exOff = exSell != null && exCmp != null && exCmp > exSell ? Math.round((1 - exSell / exCmp) * 100) : null;

  async function onPreview() {
    if (!supplier || !plan) return;
    setPreviewing(true); setError(''); setPreview(null); setApplyState(null); setResults([]);
    try {
      const data = await previewPrices(supplier.key as SupplierKey, plan.selling, plan.compare);
      setPreview(data);
      setSelected(new Set(data.rows.filter((r) => r.status === 'change' && r.selectable && r.variantId).map((r) => r.variantId as string)));
      setFilter('change'); setSearch(''); setPage(1);
      window.setTimeout(() => document.getElementById('price-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Прегледът не бе изпълнен.');
    } finally {
      setPreviewing(false);
    }
  }

  const rows = useMemo(() => preview?.rows || [], [preview]);
  const changeRows = useMemo(() => rows.filter((r) => r.status === 'change' && r.selectable && r.variantId), [rows]);
  const isUp = (r: PriceRow) => r.status === 'change' && ((r.diff ?? 0) > 0 || (!r.sellingChanged && (r.targetCompareAt ?? 0) > (r.currentCompareAt ?? 0)));
  const isDown = (r: PriceRow) => r.status === 'change' && ((r.diff ?? 0) < 0 || (!r.sellingChanged && r.compareChanged && (r.targetCompareAt ?? 0) < (r.currentCompareAt ?? Infinity)));
  const counts = useMemo(() => ({
    change: rows.filter((r) => r.status === 'change').length,
    up: rows.filter(isUp).length,
    down: rows.filter(isDown).length,
    already: rows.filter((r) => r.status === 'already').length,
    problem: rows.filter((r) => r.status === 'conflict' || r.status === 'invalid_price' || r.status === 'unmatched').length,
    all: rows.length,
  }), [rows]);
  const avgChange = useMemo(() => {
    const list = rows.filter((r) => r.status === 'change' && r.sellingChanged && r.currentPrice && r.target != null);
    if (!list.length) return null;
    return list.reduce((s, r) => s + (r.target! - r.currentPrice!) / r.currentPrice!, 0) / list.length;
  }, [rows]);
  const visible = useMemo(() => {
    let list = rows;
    if (filter === 'change') list = list.filter((r) => r.status === 'change');
    else if (filter === 'up') list = list.filter(isUp);
    else if (filter === 'down') list = list.filter(isDown);
    else if (filter === 'already') list = list.filter((r) => r.status === 'already');
    else if (filter === 'problem') list = list.filter((r) => r.status === 'conflict' || r.status === 'invalid_price' || r.status === 'unmatched');
    const q = search.trim().toLocaleLowerCase();
    return q ? list.filter((r) => `${r.sku} ${r.title}`.toLocaleLowerCase().includes(q)) : list;
  }, [rows, filter, search]);
  useEffect(() => setPage(1), [filter, search, pageSize]);
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const current = Math.min(page, totalPages);
  const pageRows = visible.slice((current - 1) * pageSize, current * pageSize);
  const pageSelectable = pageRows.filter((r) => r.status === 'change' && r.selectable && r.variantId);
  const allPage = pageSelectable.length > 0 && pageSelectable.every((r) => selected.has(r.variantId!));
  const selectedRows = changeRows.filter((r) => selected.has(r.variantId!));
  const selUp = selectedRows.filter(isUp).length;
  const selDown = selectedRows.filter(isDown).length;
  const warnCount = selectedRows.filter((r) => r.compareWarn).length;

  const previewOps = useMemo(() => {
    if (!preview) return null;
    const s = preview.selling, c = preview.compare;
    return {
      selling: (s.type === 'multiplier' ? { operation: 'multiplier', multiplier: s.multiplier } : { operation: s.type }) as SellingOpInput,
      compare: (c.type === 'multiplier' ? { operation: 'multiplier', multiplier: c.multiplier } : { operation: c.type }) as CompareOpInput,
    };
  }, [preview]);

  function tally(list: PriceApplyItemResult[], base: ApplyState): ApplyState {
    const next = { ...base, processed: base.processed + list.length };
    for (const r of list) {
      if (r.status === 'success' || r.status === 'already') next.success++;
      else if (r.status === 'failed') next.failed++;
      else next.skipped++;
    }
    return next;
  }

  async function runBatches<T extends { variantId: string; sku: string }>(kind: 'apply' | 'rollback', items: T[], send: (batch: T[]) => Promise<{ results: PriceApplyItemResult[] }>) {
    if (!supplier || !items.length) return [] as PriceApplyItemResult[];
    abortRef.current = false;
    let state: ApplyState = { kind, total: items.length, processed: 0, success: 0, skipped: 0, failed: 0, running: true };
    setApplyState(state);
    const collected: PriceApplyItemResult[] = [];
    const size = supplier.batchSize || 50;
    for (let i = 0; i < items.length; i += size) {
      if (abortRef.current) break;
      const batch = items.slice(i, i + size);
      let list: PriceApplyItemResult[];
      try { list = (await send(batch)).results; }
      catch (err) { list = batch.map((b) => ({ sku: b.sku, variantId: b.variantId, status: 'failed' as const, error: err instanceof Error ? err.message : 'Грешка при заявката.' })); }
      collected.push(...list);
      state = tally(list, state);
      setApplyState({ ...state });
      setResults([...collected]);
    }
    setApplyState({ ...state, running: false });
    return collected;
  }

  function journalPrices(kind: 'apply' | 'rollback', collected: PriceApplyItemResult[]) {
    if (!supplier) return;
    const ok = collected.filter((r) => r.status === 'success');
    if (!ok.length) return;
    const examples = ok.slice(0, 8).map((r) => ({ label: r.sku, before: r.sellingChanged ? eur(r.oldSellingPrice) : eur(r.oldCompareAtPrice), after: r.sellingChanged ? eur(r.newSellingPrice) : eur(r.newCompareAtPrice) }));
    const counts = { ok: ok.length, skipped: collected.filter((r) => r.status === 'skipped_stale' || r.status === 'conflict').length, failed: collected.filter((r) => r.status === 'failed').length };
    if (kind === 'rollback') { void addJournal({ type: 'prices-undo', supplier: supplier.key as SupplierKey, title: `Върнати ${ok.length} цени`, detail: describe, counts, examples, link: '/prices' }); return; }
    const undoItems = ok.map((r) => ({ variantId: r.variantId, sku: r.sku, oldSellingPrice: r.oldSellingPrice ?? null, newSellingPrice: r.newSellingPrice ?? null, oldCompareAtPrice: r.oldCompareAtPrice ?? null, newCompareAtPrice: r.newCompareAtPrice ?? null, sellingChanged: Boolean(r.sellingChanged), compareChanged: Boolean(r.compareChanged) }));
    void addJournal({ type: 'prices', supplier: supplier.key as SupplierKey, title: `Сменени ${ok.length} цени`, detail: describe, counts, examples, link: '/prices' }, { kind: 'prices', supplierKey: supplier.key as SupplierKey, items: undoItems });
  }

  function startApply(only?: Set<string>) {
    if (!previewOps || !supplier) return;
    setConfirmOpen(false);
    const items: ApplyBatchItem[] = changeRows
      .filter((r) => (only ? only.has(r.variantId!) : selected.has(r.variantId!)))
      .map((r) => ({ variantId: r.variantId!, sku: r.sku, oldSellingPrice: r.currentPrice, oldCompareAtPrice: r.currentCompareAt }));
    void runBatches('apply', items, (batch) => applyPriceBatch(supplier.key as SupplierKey, previewOps.selling, previewOps.compare, batch)).then((c) => journalPrices('apply', c));
  }

  function rollback() {
    if (!supplier) return;
    const items: RollbackBatchItem[] = results.filter((r) => r.status === 'success').map((r) => ({
      variantId: r.variantId, sku: r.sku, oldSellingPrice: r.oldSellingPrice ?? null, newSellingPrice: r.newSellingPrice ?? null,
      oldCompareAtPrice: r.oldCompareAtPrice ?? null, newCompareAtPrice: r.newCompareAtPrice ?? null, sellingChanged: Boolean(r.sellingChanged), compareChanged: Boolean(r.compareChanged),
    }));
    void runBatches('rollback', items, (batch) => rollbackPriceBatch(supplier.key as SupplierKey, batch)).then((c) => journalPrices('rollback', c));
  }

  function downloadReport() {
    if (!supplier) return;
    const report = { supplier: supplier.name, kind: applyState?.kind, scenario, selling: preview?.selling, compare: preview?.compare, generatedAt: new Date().toISOString(), feedSnapshotAt: preview?.feedSnapshotAt, items: results };
    downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), `ceni-${supplier.key}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`);
  }

  const describe = !plan ? 'Попълнете стойностите' : scenario === 'promo'
    ? `Зачеркната ${mult(plan.cmpMul!)} · продажна ${mult(plan.sellMul!)} · −${promoOff}%`
    : scenario === 'regular' ? `Продажна ${mult(plan.sellMul!)} · без зачеркната цена`
      : scenario === 'markup' ? `Продажна ${mult(plan.sellMul!)} · зачеркната без промяна`
        : `Продажна: ${sellType === 'keep' ? 'без промяна' : sellType === 'source' ? '= доставна' : mult(plan.sellMul!)} · Зачеркната: ${cmpType === 'keep' ? 'без промяна' : cmpType === 'clear' ? 'премахва се' : cmpType === 'source' ? '= доставна' : mult(plan.cmpMul!)}`;

  const topSell = analysis?.selling[0];
  const topCmp = analysis?.compare[0];
  const topOff = analysis?.discount[0];

  return (
    <DashboardLayout active="prices" title="Цени и промоции" subtitle={supplier ? `${supplier.name} · vendor „${supplier.vendor}“ · всички цени се смятат от доставната цена във фийда` : 'Зареждане…'}>
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      <div className="price-layout">
        <div className="stack" style={{ gap: 16 }}>
          <section className="card">
            <div className="card-head">
              <div><h2>Как са цените сега</h2><p className="card-sub">{analysis ? `Анализ на ${fmt(analysis.matched)} продукта в магазина спрямо доставната цена` : 'Анализира се текущото ценообразуване в магазина…'}</p></div>
              {analysis && topCmp && topSell ? <Button size="sm" variant="secondary" onClick={() => { setScenario('promo'); setBase(topCmp.value.toFixed(2)); setSale(topSell.value.toFixed(2)); }}>Използвай като начало</Button> : null}
            </div>
            <div className="card-body">
              {analysisError ? <div className="notice is-warn"><AlertIcon />{analysisError}</div> : !analysis ? (
                <div className="grid grid-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 96 }} />)}</div>
              ) : (
                <div className="grid grid-3">
                  <div className="kpi kpi-compact"><span className="kpi-label">Продажна цена</span><span className="kpi-value">{topSell ? mult(topSell.value) : '—'}</span><span className="kpi-foot">{topSell ? `при ${Math.round(topSell.share * 100)}% от продуктите` : ''}</span></div>
                  <div className="kpi kpi-compact"><span className="kpi-label">Зачеркната цена</span><span className="kpi-value">{topCmp ? mult(topCmp.value) : 'няма'}</span><span className="kpi-foot">{fmt(analysis.withCompare)} продукта имат зачеркната</span></div>
                  <div className="kpi kpi-compact"><span className="kpi-label">Отстъпка</span><span className="kpi-value">{topOff ? `−${topOff.value}%` : '—'}</span><span className="kpi-foot">{topOff ? `при ${Math.round(topOff.share * 100)}% от промоциите` : ''}</span></div>
                </div>
              )}
              {analysis && analysis.selling.length > 1 ? (
                <div className="insight" style={{ marginTop: 16 }}>
                  <span className="muted" style={{ fontSize: 12.5 }}>Разпределение на продажната цена (× доставна)</span>
                  {analysis.selling.map((b, i) => (
                    <div key={b.value} className={`insight-bar${i === 0 ? ' is-top' : ''}`}><b>{mult(b.value)}</b><span className="ib-track"><span style={{ width: `${Math.max(2, b.share * 100)}%` }} /></span><em>{fmt(b.count)}</em></div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <section className="card">
            <div className="card-head is-flat"><div><h2>Какво искате да направите?</h2><p className="card-sub">Изберете сценарий — ще видите точно кои цени се променят, преди да запишете.</p></div></div>
            <div className="card-body stack" style={{ gap: 18 }}>
              <div className="scenario-grid">
                {SCENARIOS.map((s) => (
                  <button key={s.key} type="button" className={`radio-card${scenario === s.key ? ' active' : ''}`} onClick={() => setScenario(s.key)}>
                    <span className="radio-ico">{s.icon}</span><span><b>{s.title}</b><small>{s.text}</small></span>
                  </button>
                ))}
              </div>

              {scenario === 'promo' ? (
                <div className="param-grid">
                  <div className="field">
                    <span>Редовна (зачеркната) цена</span>
                    <div className="input-affix"><span className="is-prefix">доставна ×</span><input inputMode="decimal" value={base} aria-invalid={parseNum(base) == null} onChange={(e) => setBase(e.target.value)} /></div>
                    <div className="chips">{['1.70', '2.00', '2.50', '3.00'].map((v) => <button key={v} type="button" className={`chip${base === v ? ' active' : ''}`} onClick={() => setBase(v)}>×{v.replace('.', ',')}</button>)}</div>
                  </div>
                  <div className="field">
                    <span>Продажна цена (с отстъпка){promoOff != null ? ` · −${promoOff}%` : ''}</span>
                    <div className="input-affix"><span className="is-prefix">доставна ×</span><input inputMode="decimal" value={sale} aria-invalid={parseNum(sale) == null || (parseNum(base) != null && parseNum(sale)! >= parseNum(base)!)} onChange={(e) => setSale(e.target.value)} /></div>
                    <div className="chips">{[10, 15, 20, 30].map((d) => { const b = parseNum(base); const v = b ? (Math.round(b * (1 - d / 100) * 100) / 100).toFixed(2) : ''; return <button key={d} type="button" className={`chip${sale === v ? ' active' : ''}`} disabled={!b} onClick={() => setSale(v)}>−{d}%</button>; })}</div>
                  </div>
                </div>
              ) : scenario === 'regular' || scenario === 'markup' ? (
                <div className="param-grid">
                  <div className="field">
                    <span>Продажна цена</span>
                    <div className="input-affix"><span className="is-prefix">доставна ×</span><input inputMode="decimal" value={base} aria-invalid={parseNum(base) == null} onChange={(e) => setBase(e.target.value)} /></div>
                    <div className="chips">{['1.50', '2.00', '2.50', '3.00'].map((v) => <button key={v} type="button" className={`chip${base === v ? ' active' : ''}`} onClick={() => setBase(v)}>×{v.replace('.', ',')}</button>)}</div>
                  </div>
                  <div className="field">
                    <span>Надценка</span>
                    <div className="kpi kpi-compact" style={{ boxShadow: 'none' }}><span className="kpi-value">{parseNum(base) ? `${Math.round((parseNum(base)! - 1) * 100)}%` : '—'}</span><span className="kpi-foot">над доставната цена{scenario === 'regular' ? ' · зачеркнатите цени се премахват' : ''}</span></div>
                  </div>
                </div>
              ) : (
                <div className="param-grid">
                  <div className="field">
                    <span>Продажна цена</span>
                    <Select<SellType> value={sellType} options={[{ value: 'keep', label: 'Без промяна' }, { value: 'multiplier', label: 'Доставна × коефициент' }, { value: 'source', label: 'Равна на доставната' }]} ariaLabel="Продажна цена" onChange={setSellType} />
                    {sellType === 'multiplier' ? <div className="input-affix"><span className="is-prefix">×</span><input inputMode="decimal" value={sellMult} aria-invalid={parseNum(sellMult) == null} onChange={(e) => setSellMult(e.target.value)} /></div> : null}
                  </div>
                  <div className="field">
                    <span>Зачеркната цена</span>
                    <Select<CmpType> value={cmpType} options={[{ value: 'keep', label: 'Без промяна' }, { value: 'multiplier', label: 'Доставна × коефициент' }, { value: 'clear', label: 'Премахни' }, { value: 'source', label: 'Равна на доставната' }]} ariaLabel="Зачеркната цена" onChange={setCmpType} />
                    {cmpType === 'multiplier' ? <div className="input-affix"><span className="is-prefix">×</span><input inputMode="decimal" value={cmpMult} aria-invalid={parseNum(cmpMult) == null} onChange={(e) => setCmpMult(e.target.value)} /></div> : null}
                  </div>
                </div>
              )}

              <div className="formula"><TagIcon size={16} /><b>{describe}</b></div>
              {plan && plan.cmpMul != null && plan.sellMul != null && plan.cmpMul <= plan.sellMul ? <div className="notice is-warn"><AlertIcon />Зачеркнатата цена трябва да е по-висока от продажната, иначе няма да се вижда като намаление.</div> : null}
              <div className="row">
                <Button variant="primary" size="lg" disabled={!supplier || !plan || previewing || applyState?.running} onClick={() => void onPreview()}>{previewing ? 'Сравнява се…' : 'Покажи промените'}</Button>
                <span className="muted" style={{ fontSize: 12.5 }}>Само преглед — нищо не се записва, докато не потвърдите.</span>
              </div>
              {previewing ? <Progress text="Зареждат се фийдът и текущите цени в Shopify…" /> : null}
            </div>
          </section>
        </div>

        <aside className="card example-card">
          <div className="card-head is-flat"><div><h2>Пример</h2><p className="card-sub">Как ще изглежда продукт в магазина</p></div></div>
          <div className="price-tag">
            <div className="pt-product">
              <span className="pt-img"><TagIcon /></span>
              <div><b className="strong">Примерен продукт</b><div className="muted" style={{ fontSize: 12.5 }}>{supplier?.name}</div></div>
            </div>
            <div className="pt-prices">
              <span className="pt-now">{exSell != null ? eur(exSell) : 'без промяна'}</span>
              {exCmp != null && exOff != null ? <span className="pt-was">{eur(exCmp)}</span> : null}
              {exOff ? <span className="pt-badge">−{exOff}%</span> : null}
            </div>
            <ul className="calc-rows">
              <li><span>Доставна цена</span><span className="row" style={{ gap: 6 }}><input className="input" style={{ width: 92, height: 30, textAlign: 'right' }} inputMode="decimal" value={example} onChange={(e) => setExample(e.target.value)} aria-label="Примерна доставна цена" />€</span></li>
              <li><span>Продажна {plan?.sellMul != null ? mult(plan.sellMul) : ''}</span><b>{exSell != null ? eur(exSell) : '—'}</b></li>
              <li><span>Зачеркната {plan?.cmpMul != null ? mult(plan.cmpMul) : ''}</span><b>{plan?.clearCompare ? 'премахва се' : exCmp != null ? eur(exCmp) : 'без промяна'}</b></li>
              <li><span>Печалба на продукт</span><b>{exSell != null ? eur(exSell - ex) : '—'}</b></li>
              <li><span>Надценка</span><b>{plan?.sellMul != null ? `${Math.round((plan.sellMul - 1) * 100)}%` : '—'}</b></li>
            </ul>
          </div>
        </aside>
      </div>

      {preview ? (
        <section className="card" id="price-preview">
          <div className="card-head">
            <div><h2>Преглед на промените</h2><p className="card-sub">{describe}</p></div>
            {applyState && !applyState.running ? <Button size="sm" variant="ghost" icon={<RefreshIcon />} onClick={() => void onPreview()}>Нов преглед</Button> : null}
          </div>
          <div className="card-body">
            <div className="kpi-grid">
              <div className="kpi is-brand"><span className="kpi-label"><span className="kpi-ico"><TagIcon /></span>За промяна</span><span className="kpi-value">{fmt(counts.change)}</span><span className="kpi-foot">{avgChange != null ? `средно ${avgChange > 0 ? '+' : ''}${(avgChange * 100).toFixed(1)}% продажна` : 'само зачеркната цена'}</span></div>
              <div className="kpi is-ok"><span className="kpi-label"><span className="kpi-ico"><TrendUpIcon /></span>Поскъпват</span><span className="kpi-value">{fmt(counts.up)}</span><span className="kpi-foot">по-висока цена</span></div>
              <div className="kpi is-err"><span className="kpi-label"><span className="kpi-ico"><PercentIcon /></span>Поевтиняват</span><span className="kpi-value">{fmt(counts.down)}</span><span className="kpi-foot">по-ниска цена</span></div>
              <div className="kpi"><span className="kpi-label"><span className="kpi-ico"><CheckIcon /></span>Вече така</span><span className="kpi-value">{fmt(counts.already)}</span><span className="kpi-foot">{fmt(counts.problem)} не са намерени или имат проблем</span></div>
            </div>
            {preview.summary.compareWarnings ? <div className="notice is-warn" style={{ marginTop: 14 }}><AlertIcon />При {fmt(preview.summary.compareWarnings)} продукта зачеркнатата цена не е по-висока от продажната.</div> : null}
          </div>

          {applyState ? (
            <div className="card-body stack" style={{ borderTop: '1px solid var(--line)' }}>
              <div className="row-between">
                <b className="strong">{applyState.kind === 'rollback' ? (applyState.running ? 'Връщане на старите цени…' : 'Старите цени са върнати') : applyState.running ? 'Записване на цените…' : 'Цените са записани'}</b>
                <span className="muted">{fmt(applyState.processed)} / {fmt(applyState.total)}</span>
              </div>
              <Progress percent={Math.round((applyState.processed / Math.max(1, applyState.total)) * 100)} />
              <div className="row">
                <Pill tone="ok">{fmt(applyState.success)} успешни</Pill>
                {applyState.skipped ? <Pill tone="warn">{fmt(applyState.skipped)} пропуснати</Pill> : null}
                {applyState.failed ? <Pill tone="err">{fmt(applyState.failed)} грешки</Pill> : null}
                <span className="spacer" />
                {applyState.running ? <Button size="sm" variant="ghost" onClick={() => { abortRef.current = true; }}>Спри</Button> : (
                  <>
                    <Button size="sm" variant="ghost" icon={<DownloadIcon />} onClick={downloadReport}>Отчет</Button>
                    {applyState.failed && applyState.kind === 'apply' ? <Button size="sm" variant="secondary" onClick={() => startApply(new Set(results.filter((r) => r.status === 'failed').map((r) => r.variantId)))}>Опитай грешките</Button> : null}
                    {applyState.kind === 'apply' && applyState.success ? <Button size="sm" variant="danger" onClick={rollback}>Върни старите цени</Button> : null}
                  </>
                )}
              </div>
            </div>
          ) : null}

          <div className="table-toolbar">
            <div className="chips">
              {([['change', 'За промяна'], ['up', 'Поскъпват'], ['down', 'Поевтиняват'], ['already', 'Вече така'], ['problem', 'Проблеми'], ['all', 'Всички']] as const).map(([key, label]) => (
                <button key={key} type="button" className={`chip${filter === key ? ' active' : ''}`} onClick={() => setFilter(key)}>{label} <span className="chip-count">{fmt(counts[key])}</span></button>
              ))}
            </div>
            <label className="search"><SearchIcon /><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="SKU или име" aria-label="Търсене" /></label>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="col-check"><input type="checkbox" aria-label="Избери страницата" checked={allPage} disabled={!pageSelectable.length || !!applyState} onChange={() => setSelected((cur) => { const n = new Set(cur); pageSelectable.forEach((r) => (allPage ? n.delete(r.variantId!) : n.add(r.variantId!))); return n; })} /></th>
                  <th>Продукт</th>
                  <th className="num">Доставна</th>
                  <th className="num">Продажна</th>
                  <th className="num">Зачеркната</th>
                  <th className="num">Промяна</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => {
                  const pctSell = changePct(r.currentPrice, r.target);
                  const canPick = r.status === 'change' && r.selectable && !!r.variantId;
                  return (
                    <tr key={r.variantId || r.sku} className={r.variantId && selected.has(r.variantId) ? 'is-selected' : r.status === 'change' ? '' : 'is-muted'}>
                      <td className="col-check"><input type="checkbox" aria-label={`Избери ${r.sku}`} checked={!!r.variantId && selected.has(r.variantId)} disabled={!canPick || !!applyState} onChange={() => r.variantId && setSelected((cur) => { const n = new Set(cur); if (n.has(r.variantId!)) n.delete(r.variantId!); else n.add(r.variantId!); return n; })} /></td>
                      <td className="cell-title"><span className="t" title={r.title}>{r.title || '—'}</span><small className="mono">{r.sku}</small></td>
                      <td className="num">{eur(r.wholesale)}</td>
                      <td className="num nowrap">{r.sellingChanged ? <><span className="strike">{eur(r.currentPrice)}</span><span className="arrow">→</span><b className="strong">{eur(r.target)}</b></> : eur(r.currentPrice)}</td>
                      <td className="num nowrap">{r.compareChanged ? <><span className="strike">{eur(r.currentCompareAt)}</span><span className="arrow">→</span><b className="strong">{r.compareMode === 'clear' ? 'няма' : eur(r.targetCompareAt ?? null)}</b></> : eur(r.currentCompareAt)}{r.compareWarn ? <span title="Не е по-висока от продажната"> ⚠</span> : null}</td>
                      <td className="num">{pctSell != null && r.sellingChanged ? <span className={pctSell > 0 ? 'delta-up' : 'delta-down'}>{pctSell > 0 ? '+' : ''}{(pctSell * 100).toFixed(1)}%</span> : <span className="faint">—</span>}</td>
                      <td>{r.status === 'change' ? <Pill tone="brand">Ще се смени</Pill> : r.status === 'already' ? <Pill tone="ok">Вече така</Pill> : <Pill tone={r.status === 'unmatched' ? 'neutral' : 'err'} title={r.reason ? reasonText[r.reason] || r.reason : undefined}>{r.status === 'unmatched' ? 'Не е в Shopify' : reasonText[r.reason || ''] || 'Проблем'}</Pill>}</td>
                    </tr>
                  );
                })}
                {!pageRows.length ? <tr><td colSpan={7} className="empty"><b>Няма редове</b>Сменете филтъра.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span>{visible.length ? `${fmt((current - 1) * pageSize + 1)}–${fmt((current - 1) * pageSize + pageRows.length)} от ${fmt(visible.length)}` : '0 реда'}</span>
            <div className="pager-actions">
              <div style={{ width: 116 }}><Select<string> value={String(pageSize)} options={[{ value: '25', label: '25 на стр.' }, { value: '50', label: '50 на стр.' }, { value: '100', label: '100 на стр.' }]} ariaLabel="Редове" onChange={(v) => setPageSize(Number(v))} /></div>
              <Button size="sm" variant="ghost" disabled={current <= 1} onClick={() => setPage(current - 1)}>Назад</Button>
              <span>{current} / {totalPages}</span>
              <Button size="sm" variant="ghost" disabled={current >= totalPages} onClick={() => setPage(current + 1)}>Напред</Button>
            </div>
          </div>
        </section>
      ) : null}

      {preview && !applyState && selected.size ? (
        <div className="actionbar">
          <div><b>{fmt(selected.size)} цени избрани</b><small>{fmt(selUp)} поскъпват · {fmt(selDown)} поевтиняват</small></div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Изчисти</Button>
            <Button size="sm" variant="secondary" onClick={() => setSelected(new Set(changeRows.map((r) => r.variantId!)))}>Всички {fmt(changeRows.length)}</Button>
            <Button size="sm" variant="primary" onClick={() => setConfirmOpen(true)}>Приложи {fmt(selected.size)} цени</Button>
          </div>
        </div>
      ) : null}

      {confirmOpen && preview ? (
        <div className="modal-overlay" onMouseDown={() => setConfirmOpen(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="price-confirm" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><TagIcon /></div>
            <h3 id="price-confirm">Промяна на {fmt(selected.size)} цени в магазина</h3>
            <p className="modal-sub">{describe}</p>
            <ul className="summary-list">
              <li><span>Поскъпват</span><b>{fmt(selUp)}</b></li>
              <li><span>Поевтиняват</span><b>{fmt(selDown)}</b></li>
              <li><span>Продажна цена се сменя</span><b>{fmt(selectedRows.filter((r) => r.sellingChanged).length)}</b></li>
              <li><span>Зачеркната цена се сменя</span><b>{fmt(selectedRows.filter((r) => r.compareChanged).length)}</b></li>
            </ul>
            {warnCount ? <div className="notice is-warn" style={{ marginTop: 12 }}><AlertIcon />{fmt(warnCount)} продукта няма да се виждат като намаление.</div> : null}
            <ul className="check-list">
              <li>Сървърът смята цената отново от доставната — не от браузъра</li>
              <li>Ако цена е сменена междувременно, продуктът се пропуска</li>
              <li>След записа може да върнете старите цени с един бутон</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setConfirmOpen(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => startApply()}>Запиши цените</Button>
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
