import { useEffect, useMemo, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, ArrowRightIcon, CheckIcon, LayersIcon, RefreshIcon, SearchIcon } from '../components/ui/Icons';
import { SKU_API_VERSION, addJournal, applySkuBatch, getSkuSuppliers, previewSkuMigration, type SkuApplyItem } from '../lib/api';
import { fmt, shortDate } from '../lib/format';
import type { SkuApplyResult, SkuMigrationRow, SkuMigrationStatus, SkuSupplierInfo, SupplierKey } from '../lib/types';

const statusPill: Record<SkuMigrationStatus, { tone: 'brand' | 'ok' | 'neutral' | 'err'; label: string }> = {
  change: { tone: 'brand', label: 'За смяна' },
  already: { tone: 'ok', label: 'Сменен' },
  unmatched: { tone: 'neutral', label: 'Не е в Shopify' },
  conflict: { tone: 'err', label: 'Проблем' },
};
const reasonText: Record<string, string> = {
  'duplicate-feed-old-sku': 'Старият код се повтаря във фийда',
  'duplicate-shopify-old-sku': 'Старият код е на няколко продукта в Shopify',
  'vendor-mismatch': 'Кодът е на продукт от друг vendor',
  'not-in-shopify': 'Нито старият, нито новият код са в Shopify',
  'feed-mapping-changed': 'Фийдът е сменен след прегледа',
  'variant-missing': 'Продуктът вече не съществува',
  'sku-changed-after-preview': 'SKU е сменен междувременно',
};
type Filter = 'change' | 'already' | 'problem' | 'all';
type Preview = Awaited<ReturnType<typeof previewSkuMigration>>;

export function SkuMigrationPage() {
  const [suppliers, setSuppliers] = useState<SkuSupplierInfo[]>([]);
  const [supplierKey, setSupplierKey] = useState<SupplierKey | ''>('');
  const [apiOk, setApiOk] = useState(false);
  const [previews, setPreviews] = useState<Partial<Record<SupplierKey, Preview>>>({});
  const [loading, setLoading] = useState<SupplierKey | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<Filter>('change');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [processed, setProcessed] = useState(0);
  const [applyTotal, setApplyTotal] = useState(0);
  const [results, setResults] = useState<SkuApplyResult[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    getSkuSuppliers()
      .then(({ apiVersion, suppliers: items }) => {
        if (apiVersion !== SKU_API_VERSION) throw new Error('Страницата е по-нова от сървъра. Презаредете след малко (нов deploy).');
        setApiOk(true);
        setSuppliers(items);
        const wanted = new URLSearchParams(window.location.search).get('supplier');
        const first = (items.find((s) => s.key === wanted) || items[0])?.key || '';
        setSupplierKey(first);
        if (first) void load(first);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Доставчиците не се заредиха.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function load(key: SupplierKey) {
    setLoading(key); setError('');
    try {
      const data = await previewSkuMigration(key);
      setPreviews((prev) => ({ ...prev, [key]: data }));
      if (key === supplierKey || !supplierKey) setSelected(new Set(data.rows.filter((r) => r.selectable && r.variantId).map((r) => r.variantId as string)));
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Прегледът не бе изпълнен.');
      return null;
    } finally {
      setLoading(null);
    }
  }

  function pick(key: SupplierKey) {
    setSupplierKey(key); setResults([]); setFilter('change'); setSearch(''); setPage(1); setError('');
    const p = previews[key];
    if (p) setSelected(new Set(p.rows.filter((r) => r.selectable && r.variantId).map((r) => r.variantId as string)));
    else { setSelected(new Set()); void load(key).then((data) => data && setSelected(new Set(data.rows.filter((r) => r.selectable && r.variantId).map((r) => r.variantId as string)))); }
  }

  const supplier = suppliers.find((s) => s.key === supplierKey) || null;
  const preview = supplierKey ? previews[supplierKey] : undefined;
  const changeRows = useMemo(() => (preview?.rows || []).filter((r) => r.selectable && r.variantId), [preview]);
  const visible = useMemo(() => {
    let rows = preview?.rows || [];
    if (filter === 'change') rows = rows.filter((r) => r.status === 'change');
    else if (filter === 'already') rows = rows.filter((r) => r.status === 'already');
    else if (filter === 'problem') rows = rows.filter((r) => r.status === 'conflict' || r.status === 'unmatched');
    const q = search.trim().toLocaleLowerCase();
    return q ? rows.filter((r) => [r.oldSku, r.newSku, r.title, r.shopifyTitle].some((v) => String(v || '').toLocaleLowerCase().includes(q))) : rows;
  }, [preview, filter, search]);
  const PAGE = 50;
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE));
  const current = Math.min(page, totalPages);
  const pageRows = visible.slice((current - 1) * PAGE, current * PAGE);
  const s = preview?.summary;
  const done = s ? s.alreadyChanged : 0;
  const totalMigratable = s ? s.alreadyChanged + s.toChange : 0;
  const percent = totalMigratable ? Math.round((done / totalMigratable) * 100) : 0;

  function toggle(row: SkuMigrationRow) {
    if (!row.selectable || !row.variantId) return;
    setSelected((cur) => { const n = new Set(cur); if (n.has(row.variantId!)) n.delete(row.variantId!); else n.add(row.variantId!); return n; });
  }

  async function apply() {
    if (!supplierKey || !supplier) return;
    const items: SkuApplyItem[] = changeRows.filter((r) => selected.has(r.variantId as string)).map((r) => ({ variantId: r.variantId as string, oldSku: r.oldSku, newSku: r.newSku }));
    if (!items.length) return;
    setConfirmOpen(false); setApplying(true); setProcessed(0); setApplyTotal(items.length); setResults([]); setError('');
    const collected: SkuApplyResult[] = [];
    const size = supplier.batchSize || 50;
    for (let i = 0; i < items.length; i += size) {
      const batch = items.slice(i, i + size);
      try {
        collected.push(...(await applySkuBatch(supplierKey, batch)).results);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Грешка при заявката.';
        collected.push(...batch.map((item) => ({ ...item, status: 'failed' as const, error: message })));
        setError(`Спряно: ${message}`);
        setProcessed(Math.min(i + batch.length, items.length)); setResults([...collected]);
        break;
      }
      setProcessed(Math.min(i + batch.length, items.length)); setResults([...collected]);
    }
    setApplying(false);
    const okRows = collected.filter((r) => r.status === 'success');
    if (okRows.length) void addJournal({ type: 'sku', supplier: supplierKey, title: `Сменени ${okRows.length} SKU`, detail: `${supplier.oldField} → ${supplier.newField}`, counts: { ok: okRows.length, skipped: collected.filter((r) => r.status === 'skipped_stale' || r.status === 'conflict').length, failed: collected.filter((r) => r.status === 'failed').length }, examples: okRows.slice(0, 8).map((r) => ({ label: '', before: r.oldSku, after: r.newSku })), link: '/sku-migration' });
    await load(supplierKey);
  }

  const succeeded = results.filter((r) => r.status === 'success' || r.status === 'already').length;
  const failedResults = results.filter((r) => r.status !== 'success' && r.status !== 'already');

  return (
    <DashboardLayout
      active="sku"
      title="Промяна на SKU"
      subtitle="Еднократна смяна на старите кодове в Shopify към новия идентификатор от фийда"
      actions={<Button variant="secondary" icon={<RefreshIcon />} disabled={!apiOk || !supplierKey || !!loading || applying} onClick={() => supplierKey && void load(supplierKey)}>Провери отново</Button>}
    >
      <div className="supplier-bar">
        <div className="seg" role="tablist" aria-label="Доставчик">
          {suppliers.map((item) => {
            const p = previews[item.key];
            return (
              <button key={item.key} type="button" className={`seg-item${supplierKey === item.key ? ' active' : ''}`} disabled={applying} onClick={() => pick(item.key)}>
                {item.name}{p ? <span className="seg-count">{p.summary.toChange ? fmt(p.summary.toChange) : '✓'}</span> : null}
              </button>
            );
          })}
        </div>
        {preview ? <span className="muted" style={{ fontSize: 12.5 }}>Проверено {shortDate(preview.generatedAt)} · {fmt(preview.shopifyVariantsScanned)} продукта в Shopify</span> : null}
      </div>
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}

      <section className="card card-pad">
        <div className="row-between" style={{ gap: 24 }}>
          <div className="row" style={{ gap: 18 }}>
            <div className="progress-ring" style={{ ['--p' as string]: percent }}><span>{s ? `${percent}%` : '—'}</span></div>
            <div>
              <h2>{!s ? 'Проверява се…' : s.toChange ? `${fmt(s.toChange)} продукта още са със стар SKU` : 'Миграцията е завършена'}</h2>
              <p className="muted" style={{ fontSize: 13, marginTop: 3 }}>{s ? `${fmt(s.alreadyChanged)} сменени · ${fmt(s.unmatched)} не са в Shopify · ${fmt(s.conflicts)} проблема` : 'Сравняват се кодовете във фийда с Shopify…'}</p>
            </div>
          </div>
          <div className="mapping-visual">
            <div className="map-field"><small>Стар SKU (фийд поле)</small><code>{supplier?.oldField || '—'}</code></div>
            <ArrowRightIcon className="map-arrow" />
            <div className="map-field is-target"><small>Нов SKU (фийд поле)</small><code>{supplier?.newField || '—'}</code></div>
          </div>
        </div>
        {loading ? <div style={{ marginTop: 16 }}><Progress text="Чете се фийдът и продуктите в Shopify…" /></div> : null}
        {supplierKey === 'b2bmarkt' && s?.duplicateTargetProducts ? (
          <div className="notice is-info" style={{ marginTop: 16 }}><LayersIcon />{fmt(s.duplicateTargetProducts)} продукта имат повтарящ се нов код ({fmt(s.duplicateTargetValues)} стойности). Позволени са, но автоматичните операции ги пропускат.</div>
        ) : null}
      </section>

      {applying || results.length ? (
        <section className="card card-pad stack">
          <div className="row-between"><b className="strong">{applying ? 'Сменят се кодовете…' : 'Готово'}</b><span className="muted">{fmt(processed)} / {fmt(applyTotal)}</span></div>
          <Progress percent={Math.round((processed / Math.max(1, applyTotal)) * 100)} />
          <div className="row"><Pill tone="ok">{fmt(succeeded)} сменени</Pill>{failedResults.length ? <Pill tone="err">{fmt(failedResults.length)} пропуснати/грешки</Pill> : null}</div>
          {!applying && failedResults.length ? (
            <div className="table-wrap" style={{ maxHeight: 260, border: '1px solid var(--line)', borderRadius: 12 }}>
              <table className="table">
                <thead><tr><th>Код</th><th>Причина</th></tr></thead>
                <tbody>{failedResults.slice(0, 100).map((r, i) => <tr key={`${r.variantId}-${i}`}><td><span className="sku-diff"><span className="old">{r.oldSku}</span>→<span className="new">{r.newSku}</span></span></td><td>{r.error || reasonText[r.reason || ''] || r.reason || 'Неизвестна грешка'}</td></tr>)}</tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {preview ? (
        <section className="card">
          <div className="table-toolbar">
            <div className="chips">
              {([['change', 'За смяна', s?.toChange], ['already', 'Сменени', s?.alreadyChanged], ['problem', 'Проблеми', (s?.conflicts || 0) + (s?.unmatched || 0)], ['all', 'Всички', preview.rows.length]] as const).map(([key, label, n]) => (
                <button key={key} type="button" className={`chip${filter === key ? ' active' : ''}`} onClick={() => { setFilter(key); setPage(1); }}>{label} <span className="chip-count">{fmt(n)}</span></button>
              ))}
            </div>
            <label className="search"><SearchIcon /><input value={search} placeholder="Код или продукт" aria-label="Търсене" onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th className="col-check" /><th>Продукт</th><th>Смяна на SKU</th><th>Статус</th><th>Бележка</th></tr></thead>
              <tbody>
                {pageRows.map((row, i) => (
                  <tr key={`${row.oldSku}-${i}`} className={row.variantId && selected.has(row.variantId) ? 'is-selected' : row.status === 'change' ? '' : 'is-muted'}>
                    <td className="col-check"><input type="checkbox" aria-label={`Избери ${row.oldSku}`} checked={Boolean(row.variantId && selected.has(row.variantId))} disabled={!row.selectable || applying} onChange={() => toggle(row)} /></td>
                    <td className="cell-title"><span className="t">{row.shopifyTitle || row.title || '—'}</span></td>
                    <td><span className="sku-diff">{row.status === 'already' ? <span className="new">{row.newSku}</span> : <><span className="old">{row.oldSku}</span><ArrowRightIcon size={13} className="faint" /><span className="new">{row.newSku}</span></>}</span></td>
                    <td><Pill tone={statusPill[row.status].tone}>{statusPill[row.status].label}</Pill></td>
                    <td className="muted">{row.duplicateTarget ? 'Повтарящ се нов код' : reasonText[row.reason || ''] || ''}</td>
                  </tr>
                ))}
                {!visible.length ? <tr><td colSpan={5} className="empty"><b>{filter === 'change' ? 'Няма продукти за смяна' : 'Няма редове'}</b>{filter === 'change' ? 'Всички кодове вече са сменени.' : 'Сменете филтъра или търсенето.'}</td></tr> : null}
              </tbody>
            </table>
          </div>
          {visible.length > PAGE ? (
            <div className="pager">
              <span>Страница {current} от {totalPages}</span>
              <div className="pager-actions">
                <Button size="sm" variant="ghost" disabled={current <= 1} onClick={() => setPage(current - 1)}>Назад</Button>
                <Button size="sm" variant="ghost" disabled={current >= totalPages} onClick={() => setPage(current + 1)}>Напред</Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {preview && selected.size && !applying ? (
        <div className="actionbar">
          <div><b>{fmt(selected.size)} избрани</b><small>от {fmt(changeRows.length)} за смяна</small></div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Изчисти</Button>
            <Button size="sm" variant="primary" onClick={() => setConfirmOpen(true)}>Смени {fmt(selected.size)} SKU</Button>
          </div>
        </div>
      ) : null}

      {confirmOpen ? (
        <div className="modal-overlay" onMouseDown={() => setConfirmOpen(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sku-confirm" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><CheckIcon /></div>
            <h3 id="sku-confirm">Да сменя ли {fmt(selected.size)} SKU?</h3>
            <p className="modal-sub">{supplier?.name}: от полето „{supplier?.oldField}“ към „{supplier?.newField}“.</p>
            <ul className="check-list">
              <li>Всеки продукт се проверява отново точно преди запис</li>
              <li className="no">Цени, наличности, имена и баркодове не се пипат</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setConfirmOpen(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => void apply()}>Смени SKU</Button>
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
