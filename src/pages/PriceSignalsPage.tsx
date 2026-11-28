import { useEffect, useMemo, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, ArrowRightIcon, DownloadIcon, PercentIcon, RefreshIcon, SearchIcon, TagIcon, TrendUpIcon } from '../components/ui/Icons';
import { getPriceSignals } from '../lib/api';
import { ago, downloadBlob, eur, fmt, navigate, nf, SUPPLIER_NAMES, toCsv } from '../lib/format';
import type { PriceSignalFlag, PriceSignalsReport, SupplierKey } from '../lib/types';

const SUPPLIERS: SupplierKey[] = ['megapap', 'b2bmarkt', 'symetron'];
const FLAG: Record<PriceSignalFlag, { label: string; tone: 'err' | 'warn' | 'ok' | 'info' | 'brand' }> = {
  loss: { label: 'Под доставна', tone: 'err' },
  low: { label: 'Нисък марж', tone: 'warn' },
  underpriced: { label: 'За поскъпване', tone: 'brand' },
  overpriced: { label: 'За поевтиняване', tone: 'info' },
  'compare-issue': { label: 'Зачеркната ≤ цена', tone: 'warn' },
};
type Filter = 'all' | PriceSignalFlag;
const pct = (n: number) => `${(n * 100).toFixed(1).replace('.', ',')}%`;
const mult = (n: number | null) => (n == null ? '—' : `×${nf.format(Math.round(n * 100) / 100)}`);

export function PriceSignalsPage() {
  const [supplier, setSupplier] = useState<SupplierKey>(() => (new URLSearchParams(window.location.search).get('supplier') as SupplierKey) || 'megapap');
  const [min, setMin] = useState(1.3);
  const [report, setReport] = useState<PriceSignalsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(0);

  async function load(key = supplier, m = min) {
    setLoading(true); setError('');
    try { setReport(await getPriceSignals(key, m)); setPage(0); }
    catch (err) { setError(err instanceof Error ? err.message : 'Анализът не бе изпълнен.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { setReport(null); setCategory(''); setFilter('all'); void load(supplier, min); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [supplier, min]);

  const counts = report?.counts;
  const visible = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return (report?.signals || []).filter((s) => (filter === 'all' || s.flags.includes(filter)) && (!category || s.category === category) && (!q || `${s.title} ${s.sku}`.toLocaleLowerCase().includes(q)));
  }, [report, filter, search, category]);
  const PAGE = 40;
  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  const rows = visible.slice(page * PAGE, (page + 1) * PAGE);

  function exportCsv() {
    if (!report) return;
    downloadBlob(new Blob([toCsv(['SKU', 'Продукт', 'Категория', 'Доставна', 'Цена', 'Зачеркната', 'По правилото', 'Коефициент', 'Марж %', 'Сигнали'], visible.map((s) => [s.sku, s.title, s.category, s.wholesale, s.price, s.compareAt ?? '', s.expected ?? '', s.multiplier.toFixed(2), (s.margin * 100).toFixed(1), s.flags.map((f) => FLAG[f].label).join('; ')]))], { type: 'text/csv;charset=utf-8' }), `cenovi-signali-${supplier}.csv`);
  }

  const marginTone = (m: number) => (m < 0 ? 'is-bad' : m < 1 - 1 / min ? 'is-low' : '');

  return (
    <DashboardLayout
      active="signals"
      title="Ценови сигнали и марж"
      subtitle="Къде цените в магазина не отговарят на днешната доставна цена"
      actions={<Button variant="secondary" icon={<RefreshIcon />} disabled={loading} onClick={() => void load()}>Провери отново</Button>}
    >
      <div className="supplier-bar">
        <div className="seg" role="tablist" aria-label="Доставчик">
          {SUPPLIERS.map((k) => <button key={k} type="button" className={`seg-item${supplier === k ? ' active' : ''}`} disabled={loading} onClick={() => setSupplier(k)}>{SUPPLIER_NAMES[k]}</button>)}
        </div>
        <div className="row">
          <span className="muted" style={{ fontSize: 12.5 }}>Минимален марж:</span>
          <div className="chips">
            {[1.2, 1.3, 1.5].map((m) => <button key={m} type="button" className={`chip${min === m ? ' active' : ''}`} disabled={loading} onClick={() => setMin(m)}>×{nf.format(m)} ({Math.round((1 - 1 / m) * 100)}%)</button>)}
          </div>
        </div>
      </div>
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      {loading && !report ? <div className="card card-pad"><Progress text="Сравняват се цените в магазина с днешния фийд…" /></div> : null}

      {report && counts ? (
        <>
          <div className="kpi-grid">
            <div className="kpi is-ok"><span className="kpi-label"><span className="kpi-ico"><PercentIcon /></span>Среден марж</span><span className="kpi-value">{pct(report.avgMargin)}</span><span className="kpi-foot">{fmt(report.matched)} продукта в магазина</span></div>
            <button type="button" className={`kpi is-err`} onClick={() => setFilter('loss')}><span className="kpi-label"><span className="kpi-ico"><AlertIcon /></span>Под доставна цена</span><span className="kpi-value">{fmt(counts.loss)}</span><span className="kpi-foot">губите на всяка продажба</span></button>
            <button type="button" className="kpi is-warn" onClick={() => setFilter('low')}><span className="kpi-label"><span className="kpi-ico"><PercentIcon /></span>Нисък марж</span><span className="kpi-value">{fmt(counts.low)}</span><span className="kpi-foot">под ×{nf.format(min)}</span></button>
            <button type="button" className="kpi is-brand" onClick={() => setFilter('underpriced')}><span className="kpi-label"><span className="kpi-ico"><TrendUpIcon /></span>За поскъпване</span><span className="kpi-value">{fmt(counts.underpriced)}</span><span className="kpi-foot">доставчикът е вдигнал цената</span></button>
            <button type="button" className="kpi is-info" onClick={() => setFilter('overpriced')}><span className="kpi-label"><span className="kpi-ico"><TagIcon /></span>За поевтиняване</span><span className="kpi-value">{fmt(counts.overpriced)}</span><span className="kpi-foot">доставчикът е свалил цената</span></button>
          </div>

          <div className="notice is-info" style={{ alignItems: 'center' }}>
            <TagIcon />
            <span style={{ flex: 1 }}>{report.rule.reliable
              ? <>Правилото в магазина за {report.supplierName}: продажна <b>{mult(report.rule.selling)}</b> от доставната ({Math.round(report.rule.sellingShare * 100)}% от продуктите){report.rule.compare ? <>, зачеркната <b>{mult(report.rule.compare)}</b></> : null}. „По правилото“ е цената по това правило с днешната доставна цена.</>
              : <>При {report.supplierName} няма едно общо правило — най-честото ({mult(report.rule.selling)}) е само при {Math.round(report.rule.sellingShare * 100)}% от продуктите. Затова тук показваме само загуби, нисък марж и проблеми със зачеркнатата цена.</>} Проверено {ago(report.generatedAt)}.</span>
            {report.applyEnabled ? <Button size="sm" variant="secondary" onClick={() => navigate('/prices')}>Оправи в Цени<ArrowRightIcon size={14} /></Button> : null}
          </div>

          <div className="two-col">
            <section className="card" style={{ minWidth: 0 }}>
              <div className="table-toolbar">
                <div className="chips">
                  <button type="button" className={`chip${filter === 'all' ? ' active' : ''}`} onClick={() => { setFilter('all'); setPage(0); }}>Всички <span className="chip-count">{fmt(report.signalsTotal)}</span></button>
                  {(Object.keys(FLAG) as PriceSignalFlag[]).map((f) => (
                    <button key={f} type="button" className={`chip${filter === f ? ' active' : ''}`} onClick={() => { setFilter(f); setPage(0); }}>{FLAG[f].label} <span className="chip-count">{fmt(f === 'compare-issue' ? counts.compareIssue : counts[f as keyof typeof counts])}</span></button>
                  ))}
                </div>
                <div className="row">
                  <label className="search"><SearchIcon /><input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder="Продукт или SKU" aria-label="Търсене" /></label>
                  <Button size="sm" variant="ghost" icon={<DownloadIcon />} disabled={!visible.length} onClick={exportCsv}>CSV</Button>
                </div>
              </div>
              {category ? <div className="match-strip">Категория: <b className="strong">{category}</b><button type="button" className="link-btn" onClick={() => setCategory('')}>Покажи всички</button></div> : null}
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Продукт</th><th className="num">Доставна</th><th className="num">Цена сега</th><th className="num">По правилото</th><th className="num">Марж</th><th>Сигнал</th></tr></thead>
                  <tbody>
                    {rows.map((s) => (
                      <tr key={s.variantId}>
                        <td className="cell-title"><span className="t" title={s.title}>{s.title}</span><small><span className="mono">{s.sku}</span> · {s.category}</small></td>
                        <td className="num">{eur(s.wholesale)}</td>
                        <td className="num"><b className="strong">{eur(s.price)}</b>{s.compareAt ? <small className="strike">{eur(s.compareAt)}</small> : null}</td>
                        <td className="num">{s.expected != null ? eur(s.expected) : '—'}{s.drift ? <small className={s.drift > 0 ? 'delta-up' : 'delta-down'}>{s.drift > 0 ? '+' : ''}{(s.drift * 100).toFixed(1)}%</small> : null}</td>
                        <td className="num"><span className={s.margin < 0 ? 'delta-down' : ''}>{pct(s.margin)}</span><small>{mult(s.multiplier)}</small></td>
                        <td><div className="chips">{s.flags.map((f) => <Pill key={f} tone={FLAG[f].tone}>{FLAG[f].label}</Pill>)}</div></td>
                      </tr>
                    ))}
                    {!rows.length ? <tr><td colSpan={6} className="empty"><b>Няма сигнали</b>{filter === 'all' ? 'Цените отговарят на доставните.' : 'Сменете филтъра.'}</td></tr> : null}
                  </tbody>
                </table>
              </div>
              <div className="pager">
                <span>{fmt(visible.length)} продукта{report.signalsTotal > report.signals.length ? ` · показани първите ${fmt(report.signals.length)}` : ''}</span>
                <div className="pager-actions">
                  <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Назад</Button>
                  <span>{page + 1} / {pages}</span>
                  <Button size="sm" variant="ghost" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Напред</Button>
                </div>
              </div>
            </section>

            <aside className="card sticky-col" style={{ display: 'block' }}>
              <div className="card-head is-flat"><div><h2>Марж по категория</h2><p className="card-sub">Най-големите категории. Кликнете за филтър.</p></div></div>
              <div className="card-body stack" style={{ gap: 12, paddingTop: 6 }}>
                {report.categories.slice(0, 16).map((c) => (
                  <button key={c.category} type="button" className="link-btn" style={{ color: 'inherit', textAlign: 'left', fontWeight: 500 }} onClick={() => { setCategory(c.category); setPage(0); }}>
                    <div className="row-between" style={{ fontSize: 12.5, marginBottom: 4 }}>
                      <span className="strong" style={{ fontWeight: 600 }}>{c.category}</span>
                      <span className="muted">{fmt(c.products)} пр.{c.low ? ` · ${c.low} нисък` : ''}</span>
                    </div>
                    <div className="margin-bar"><span className="track"><span className={marginTone(c.avgMargin)} style={{ width: `${Math.max(2, Math.min(100, c.avgMargin * 100 / 0.7))}%` }} /></span><b className="num">{pct(c.avgMargin)}</b></div>
                  </button>
                ))}
              </div>
            </aside>
          </div>
        </>
      ) : null}
    </DashboardLayout>
  );
}
