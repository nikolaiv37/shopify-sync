import { useEffect, useMemo, useRef, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, CheckIcon, DownloadIcon, InfoIcon, RefreshIcon, SearchIcon } from '../components/ui/Icons';
import { previewInventory, applyInventoryBatch, persistInventoryMappings, getInventoryHistory, discoverInventoryIdentities, runSync, getRuns, type InventoryReadProgress } from '../lib/api';
import { downloadBlob, fmt, shortDate, SUPPLIER_INITIALS, toCsv } from '../lib/format';
import type { InventoryPreview, InventoryHistory, IdentityDiscovery, InventoryBatchResult, SupplierKey, SyncSummary, RecentRun } from '../lib/types';

const SUPPLIERS = [{ key: 'megapap' as const, name: 'MegaPap' }, { key: 'b2bmarkt' as const, name: 'B2BMarkt' }, { key: 'symetron' as const, name: 'Symetron' }];
const names: Record<string, string> = Object.fromEntries(SUPPLIERS.map((s) => [s.key, s.name]));
const DAY = 86_400_000;

const statusLabel: Record<string, string> = {
  change: 'Ще се обнови', already: 'Актуално', unmatched: 'Не е намерен', conflict: 'Конфликт', invalid_quantity: 'Невалидна наличност',
  skipped: 'Пропуснат', verified: 'Потвърден', insufficient: 'Недостатъчни данни', success: 'Обновен', stale: 'Променен междувременно', failed: 'Грешка',
};
const statusTone: Record<string, 'ok' | 'warn' | 'err' | 'info' | 'neutral' | 'brand'> = {
  change: 'brand', already: 'ok', verified: 'ok', success: 'ok', unmatched: 'neutral', skipped: 'neutral', conflict: 'err', invalid_quantity: 'warn', insufficient: 'warn', stale: 'warn', failed: 'err',
};
const reasons: Record<string, string> = {
  'missing-persisted-mapping': 'Продуктът още не е свързан с доставчика — използвайте „Настрой“.',
  'missing-shopify-variant': 'Продуктът го няма в Shopify.',
  'owned-by-other-supplier': 'Наличността се управлява от друг доставчик.',
  'ownership-source-missing-review': 'Доставчикът-собственик вече не го предлага. Нужен е преглед.',
  'duplicate-supplier-identifier': 'Доставчикът има два продукта с този код.',
  'duplicate-shopify-destination': 'Кодът сочи към няколко продукта в Shopify.',
  'invalid-quantity': 'Доставчикът е подал отрицателна или невалидна наличност.',
  'missing-quantity': 'Доставчикът не е посочил наличност.',
  'unsupported-quantity': 'Неразпозната стойност на наличност.',
  'unresolved-ownership': 'Не е ясно кой доставчик управлява наличността.',
  'inventory-not-tracked': 'В Shopify не е включено следене на наличност.',
  'location-inventory-unavailable': 'Няма наличност за локацията в Shopify.',
  'ambiguous-evidence': 'Данните сочат към различни продукти.',
  'insufficient-evidence': 'Няма достатъчно данни за сигурно свързване.',
  'cross-supplier-or-destination-conflict': 'Продуктът се припокрива с друг доставчик.',
  'supplier-quantity-changed-after-preview': 'Доставчикът е сменил наличността междувременно — направете нов преглед.',
  'quantity-changed-after-preview': 'Наличността в Shopify е сменена междувременно — направете нов преглед.',
  'persisted-identity': 'Свързан', 'corroborated-evidence': 'Потвърден по няколко признака',
};
const isProblem = (status: string) => !['change', 'already', 'verified'].includes(status);

function syncAge(iso?: string, now = Date.now()) {
  if (!iso) return { label: 'никога', tone: 'err' as const };
  const days = Math.floor((now - new Date(iso).getTime()) / DAY);
  const label = days <= 0 ? 'днес' : days === 1 ? 'вчера' : `преди ${days} дни`;
  return { label, tone: days > 30 ? 'err' as const : days > 7 ? 'warn' as const : 'ok' as const };
}

type Row = {
  rowId: string; supplier: SupplierKey; supplierProductId: string; itemCode: string; title: string; shopifyTitle?: string; currentSku?: string;
  variantId: string | null; currentQuantity: number | null; quantity: number | null; delta: number | null; status: string; reason: string | null; owner?: SupplierKey; overlap?: boolean;
};
type ProgressState = { phase: 'check' | 'write'; processed: number; total: number; updated: number; skipped: number; errors: number };
type SyncResult = { updated: number; skipped: number; errors: number; unprocessed: number; stopped: boolean; at: string };
type DetailTab = 'change' | 'problems' | 'all';

export function InventorySyncPage() {
  const [previews, setPreviews] = useState<Partial<Record<SupplierKey, InventoryPreview>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [working, setWorking] = useState<SupplierKey | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<InventoryHistory[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [portalHistory, setPortalHistory] = useState<RecentRun[]>([]);
  const [portal, setPortal] = useState<Partial<Record<SupplierKey, SyncSummary>>>({});
  const [discovery, setDiscovery] = useState<IdentityDiscovery | null>(null);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [results, setResults] = useState<Partial<Record<SupplierKey, SyncResult>>>({});
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ suppliers: SupplierKey[] } | null>(null);
  const [approvals, setApprovals] = useState<Partial<Record<SupplierKey, boolean>>>({});
  const [portalConfirm, setPortalConfirm] = useState<SupplierKey | null>(null);
  const [portalLarge, setPortalLarge] = useState(false);
  const [mappingConfirm, setMappingConfirm] = useState(false);
  const [detail, setDetail] = useState<{ source: SupplierKey | 'discovery'; tab: DetailTab } | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const guard = useRef(false);
  const stopMapping = useRef(false);

  async function loadHistory() {
    const res = await Promise.allSettled([getInventoryHistory(), getRuns()]);
    if (res[0].status === 'fulfilled') { setHistory(res[0].value.runs); setHistoryError(''); } else setHistoryError('Историята не можа да се зареди.');
    if (res[1].status === 'fulfilled') setPortalHistory(res[1].value.runs.filter((r) => r.target === 'b2bcenter'));
  }
  useEffect(() => {
    void loadHistory();
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!confirm && !mappingConfirm && !portalConfirm) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setConfirm(null); setMappingConfirm(false); setPortalConfirm(null); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirm, mappingConfirm, portalConfirm]);

  const expired = (p?: InventoryPreview) => !p || clock >= new Date(p.expiresAt).getTime();
  const valid = (key: SupplierKey) => { const p = previews[key]; return p && !expired(p) ? p : undefined; };

  async function task(key: string, action: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true; setBusy(key); setError(''); setMessage(''); setProgress(null); setStartedAt(Date.now());
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Операцията не бе изпълнена.'); }
    finally { if (key.startsWith('apply') || key === 'backfill') await loadHistory(); guard.current = false; setBusy(null); setWorking(null); setClock(Date.now()); }
  }

  function readProgress(value: InventoryReadProgress) {
    if (typeof value === 'number') { setMessage(`Прочетени ${fmt(value)} продукта от Shopify…`); return; }
    if (value.stage === 'feed') setMessage('Изтегля се фийдът на доставчика…');
    else if (value.stage === 'shopify') setMessage('Четат се продуктите в Shopify…');
    else if (value.stage === 'quantities') {
      setMessage(`Сравняват се наличностите: ${fmt(value.processed)} от ${fmt(value.total)}`);
      setProgress({ phase: 'check', processed: value.processed || 0, total: value.total || 0, updated: 0, skipped: 0, errors: 0 });
    }
  }

  async function checkOne(supplier: SupplierKey) {
    setWorking(supplier);
    const p = await previewInventory(supplier, true, readProgress);
    setPreviews((prev) => ({ ...prev, [supplier]: p }));
    setResults((prev) => ({ ...prev, [supplier]: undefined }));
    setProgress(null);
    return p;
  }

  async function inspect(supplier: SupplierKey) {
    await task(`preview-${supplier}`, async () => {
      setOutcomes({});
      const p = await checkOne(supplier);
      setMessage(p.summary.changes ? `${names[supplier]}: ${fmt(p.summary.changes)} промени чакат синхронизация.` : `${names[supplier]}: всичко е актуално.`);
    });
  }

  async function inspectAll() {
    await task('preview-all', async () => {
      setOutcomes({});
      let total = 0;
      for (const s of SUPPLIERS) total += (await checkOne(s.key)).summary.changes;
      setMessage(total ? `Прегледът е готов: ${fmt(total)} промени чакат. Нищо не е променено.` : 'Прегледът е готов: всички наличности са актуални.');
    });
  }

  async function writeSupplier(supplier: SupplierKey, allowLarge: boolean) {
    const p = previews[supplier];
    if (!p || expired(p) || !p.canApply) throw new Error(`${names[supplier]}: направете нов преглед.`);
    setWorking(supplier);
    const counts = { updated: 0, skipped: 0, errors: 0 };
    setProgress({ phase: 'write', processed: 0, total: p.summary.changes, ...counts });
    let stopped = false;
    try {
      for (const [index, token] of p.batches.entries()) {
        setMessage(`${names[supplier]}: партида ${index + 1} от ${p.batches.length}`);
        const result: InventoryBatchResult = await applyInventoryBatch(supplier, token, allowLarge);
        for (const k of ['updated', 'skipped', 'errors'] as const) counts[k] += result.counts[k];
        setProgress({ phase: 'write', processed: counts.updated + counts.skipped + counts.errors, total: p.summary.changes, ...counts });
        setOutcomes((prev) => ({ ...prev, ...Object.fromEntries(result.results.filter((r) => r.rowId).map((r) => [r.rowId!, r.status])) }));
      }
    } catch (e) { stopped = true; throw e; }
    finally {
      const unprocessed = Math.max(0, p.summary.changes - counts.updated - counts.skipped - counts.errors);
      setResults((prev) => ({ ...prev, [supplier]: { ...counts, unprocessed, stopped, at: new Date().toISOString() } }));
      setPreviews((prev) => ({ ...prev, [supplier]: undefined }));
    }
    return counts;
  }

  function openSync(list: SupplierKey[]) {
    const ready = list.filter((s) => valid(s)?.canApply);
    if (!ready.length) return;
    setApprovals({});
    setConfirm({ suppliers: ready });
  }

  async function confirmSync() {
    if (!confirm) return;
    const queue = confirm.suppliers;
    const allow = approvals;
    setConfirm(null);
    await task(`apply-${queue.join(',')}`, async () => {
      const done: string[] = [];
      for (const s of queue) {
        const counts = await writeSupplier(s, Boolean(allow[s]));
        done.push(`${names[s]}: ${fmt(counts.updated)} обновени`);
      }
      setProgress(null);
      setMessage(`Готово. ${done.join(' · ')}.`);
    });
  }

  async function saveMappings() {
    setMappingConfirm(false);
    const report = discovery;
    if (!report || Date.now() >= new Date(report.expiresAt).getTime()) { setError('Прегледът на свързването е изтекъл. Направете нов преглед.'); return; }
    stopMapping.current = false;
    await task('backfill', async () => {
      if (report.supplier) setWorking(report.supplier);
      let saved = 0, skipped = 0, errors = 0;
      setProgress({ phase: 'write', processed: 0, total: report.proposedMappings, updated: 0, skipped: 0, errors: 0 });
      for (const [index, token] of report.batches.entries()) {
        if (stopMapping.current) break;
        setMessage(`Свързване: партида ${index + 1} от ${report.batches.length}`);
        const result = await persistInventoryMappings(token, index === 0);
        saved += result.counts.updated; skipped += result.counts.skipped; errors += result.counts.errors;
        setProgress({ phase: 'write', processed: saved + skipped + errors, total: report.proposedMappings, updated: saved, skipped, errors });
      }
      setMessage(`Свързани ${fmt(saved)} продукта · ${fmt(skipped)} пропуснати · ${fmt(errors)} грешки. Наличностите не са променени.`);
      setDetail(null);
      if (report.supplier && !stopMapping.current && !errors) {
        const p = await checkOne(report.supplier);
        setMessage(p.canApply ? `${names[report.supplier]}: свързването е готово. ${fmt(p.summary.changes)} промени чакат синхронизация.` : `${names[report.supplier]}: свързването е готово.`);
      }
    });
  }

  async function inspectMappings() {
    await task('discovery', async () => {
      setDiscovery(await discoverInventoryIdentities(undefined, readProgress));
      setDetail({ source: 'discovery', tab: 'all' });
      setPage(0);
      setMessage('Свързването на всички доставчици е прегледано. Нищо не е записано.');
    });
  }

  async function inspectPortal(supplier: SupplierKey) {
    await task(`portal-preview-${supplier}`, async () => {
      const result = await runSync({ supplierKey: supplier, target: 'b2bcenter', dryRun: true });
      if (result.summary) setPortal((prev) => ({ ...prev, [supplier]: result.summary! }));
      setMessage(`B2BCenter · ${names[supplier]}: ${fmt(result.summary?.planned || 0)} промени. Нищо не е записано.`);
      await loadHistory();
    });
  }

  async function applyPortal() {
    const supplier = portalConfirm;
    if (!supplier) return;
    setPortalConfirm(null);
    await task(`apply-portal-${supplier}`, async () => {
      const p = portal[supplier];
      const result = await runSync({ supplierKey: supplier, target: 'b2bcenter', dryRun: false, confirm: true, allowLargeApply: portalLarge, previewToken: p?.previewToken || undefined });
      setMessage(`B2BCenter: ${fmt(result.summary?.updated || 0)} обновени, ${fmt(result.summary?.errors || 0)} грешки${result.summary?.safety?.thresholdBlocked ? ' — спряно от прага за безопасност' : ''}.`);
      setPortal((prev) => ({ ...prev, [supplier]: undefined }));
    });
  }

  // ---------- derived ----------
  const ready = SUPPLIERS.map((s) => valid(s.key)).filter((p): p is InventoryPreview => !!p);
  const pendingChanges = ready.filter((p) => p.canApply).reduce((sum, p) => sum + p.summary.changes, 0);
  const syncable = SUPPLIERS.filter((s) => valid(s.key)?.canApply).map((s) => s.key);
  const lastSuccess = (key: SupplierKey) => history.find((h) => h.supplier === key && h.operation === 'inventory' && h.status === 'complete' && h.totals.errors === 0 && h.totals.updated > 0);
  const oldest = SUPPLIERS.map((s) => lastSuccess(s.key)?.finishedAt).reduce<string | undefined | null>((acc, iso) => (acc === null ? null : !iso ? null : !acc || iso < acc ? iso : acc), undefined);
  const step = !ready.length ? 1 : pendingChanges ? 2 : 3;
  const elapsed = Math.max(0, Math.floor((clock - startedAt) / 1000));
  const percent = progress?.total ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : undefined;

  const detailRows: Row[] = useMemo(() => {
    if (!detail) return [];
    if (detail.source === 'discovery') return (discovery?.rows || []) as Row[];
    return (previews[detail.source]?.rows || []) as Row[];
  }, [detail, discovery, previews]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return detailRows.filter((row) => {
      const tab = detail?.tab || 'all';
      if (tab === 'change' && row.status !== 'change') return false;
      if (tab === 'problems' && !isProblem(row.status)) return false;
      return !q || `${row.title} ${row.shopifyTitle || ''} ${row.itemCode} ${row.supplierProductId} ${row.currentSku || ''}`.toLowerCase().includes(q);
    });
  }, [detailRows, detail, search]);
  const PAGE = 25;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const counts = useMemo(() => ({
    change: detailRows.filter((r) => r.status === 'change').length,
    problems: detailRows.filter((r) => isProblem(r.status)).length,
    all: detailRows.length,
  }), [detailRows]);

  function openDetail(source: SupplierKey | 'discovery', tab: DetailTab) {
    setDetail({ source, tab });
    setSearch('');
    setPage(0);
    window.setTimeout(() => document.getElementById('inv-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }

  function exportProblems() {
    const rows = detailRows.filter((r) => isProblem(r.status));
    const header = ['Доставчик', 'Продукт', 'Код', 'SKU в Shopify', 'Сега', 'Доставчик', 'Статус', 'Причина'];
    downloadBlob(new Blob([toCsv(header, rows.map((r) => [names[r.supplier], r.shopifyTitle || r.title, r.itemCode || r.supplierProductId, r.currentSku || '', r.currentQuantity ?? '', r.quantity ?? '', statusLabel[r.status] || r.status, r.reason ? reasons[r.reason] || r.reason : '']))], { type: 'text/csv;charset=utf-8' }), 'nalichnosti-problemi.csv');
  }

  const timeline = useMemo(() => [
    ...history.map((h) => ({ key: h.runId, at: h.finishedAt, tone: h.status === 'complete' && !h.totals.errors ? '' : 'is-warn', title: `${names[h.supplier] || 'Всички'} · ${h.operation === 'backfill' ? 'свързване на продукти' : 'наличности в Shopify'}`, detail: `${fmt(h.totals.updated)} обновени · ${fmt(h.totals.skipped)} пропуснати${h.totals.errors ? ` · ${fmt(h.totals.errors)} грешки` : ''}${h.status === 'complete' ? '' : ' · частично'}`, examples: h.recentUpdates || [] })),
    ...portalHistory.map((h, i) => ({ key: `portal-${i}`, at: h.finishedAt || '', tone: 'is-info', title: `${h.supplier} · B2BCenter ${h.mode === 'apply' ? 'синхронизация' : 'преглед'}`, detail: `${fmt(h.updated)} обновени · ${fmt(h.skipped)} пропуснати${h.errors ? ` · ${fmt(h.errors)} грешки` : ''}`, examples: [] })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 12), [history, portalHistory]);

  const confirmPreviews = (confirm?.suppliers || []).map((s) => ({ key: s, p: previews[s]! })).filter((x) => x.p);
  const confirmBlocked = confirmPreviews.some((x) => x.p.thresholdExceeded && !approvals[x.key]);

  return (
    <DashboardLayout
      active="inventory"
      title="Наличности"
      subtitle="Обновете количествата в Shopify спрямо фийдовете на доставчиците"
      actions={
        <>
          <Button variant="secondary" icon={<RefreshIcon />} disabled={!!busy} onClick={() => void inspectAll()}>Провери всички</Button>
          <Button variant="primary" disabled={!!busy || !syncable.length} onClick={() => openSync(syncable)}>
            {pendingChanges ? `Синхронизирай всички · ${fmt(pendingChanges)}` : 'Синхронизирай всички'}
          </Button>
        </>
      }
    >
      <section className="card sync-hero">
        <div>
          <div className="steps" aria-label="Стъпки">
            <span className={`step ${step > 1 ? 'is-done' : 'is-now'}`}><i />Провери</span>
            <span className={`step ${step === 2 ? 'is-now' : step > 2 ? 'is-done' : ''}`}><i />Синхронизирай</span>
            <span className={`step ${step === 3 ? 'is-done' : ''}`}><i />Готово</span>
          </div>
          <p style={{ marginTop: 10 }}>
            {step === 1 ? '„Провери“ само чете — сравнява фийда с Shopify и показва какво ще се промени.' : step === 2 ? `${fmt(pendingChanges)} промени чакат. „Синхронизирай“ ги записва в Shopify.` : 'Всички проверени доставчици са актуални.'}
          </p>
        </div>
        <div className="row">
          <Pill tone={oldest === null ? 'err' : syncAge(oldest || undefined, clock).tone} dot>Най-стар синхрон: {oldest === null ? 'никога' : syncAge(oldest || undefined, clock).label}</Pill>
        </div>
      </section>

      {busy ? (
        <section className="card card-pad stack" role="status">
          <div className="row-between">
            <b className="strong">{message || 'Подготовка…'}</b>
            <span className="muted">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
          </div>
          <Progress percent={percent} />
          <div className="row-between muted" style={{ fontSize: 12.5 }}>
            <span>{progress ? `${fmt(progress.processed)} от ${fmt(progress.total)}${progress.phase === 'write' ? ` · ${fmt(progress.updated)} записани · ${fmt(progress.skipped)} пропуснати · ${fmt(progress.errors)} грешки` : ''}` : 'Прегледът не променя нищо в Shopify.'}</span>
            <span>{progress && progress.processed > 0 && progress.processed < progress.total ? `≈ ${Math.max(1, Math.ceil((elapsed / progress.processed) * (progress.total - progress.processed) / 60))} мин остават` : ''}</span>
          </div>
          {busy === 'backfill' ? <div><Button size="sm" onClick={() => { stopMapping.current = true; setMessage('Ще спре след текущата партида.'); }}>Спри след текущата партида</Button></div> : null}
        </section>
      ) : null}
      {!busy && message ? <div className="notice is-ok" aria-live="polite"><CheckIcon />{message}</div> : null}
      {error ? <div className="notice is-error" role="alert"><AlertIcon /><span>{error} Завършените партиди остават записани — направете нов преглед.</span></div> : null}

      <section className="sync-lanes">
        {SUPPLIERS.map((s) => {
          const p = previews[s.key];
          const isExpired = !!p && expired(p);
          const result = results[s.key];
          const last = lastSuccess(s.key);
          const age = syncAge(last?.finishedAt, clock);
          const active = working === s.key && !!busy;
          const problems = p ? p.rows.filter((r) => isProblem(r.status)).length : 0;
          const needsSetup = !!p?.setup?.batches.length;
          const total = p ? Math.max(1, p.summary.alreadyCorrect + p.summary.changes + p.summary.skipped) : 1;
          const blockedReason = p ? (p.feedHealth?.blocked ? 'Фийдът изглежда непълен — синхронизацията е спряна за безопасност.' : p.prerequisites[0]) : '';
          return (
            <article key={s.key} className={`card lane${active ? ' is-active' : ''}`}>
              <div className="lane-head">
                <span className={`sc-avatar ${s.key}`}>{SUPPLIER_INITIALS[s.key]}</span>
                <div>
                  <div className="sc-name">{s.name}</div>
                  <div className="sc-meta">{p ? `Shopify · ${p.location.name}` : 'Shopify'}</div>
                </div>
                <span className="spacer" />
                <Pill tone={age.tone} dot title={last ? shortDate(last.finishedAt) : undefined}>{age.label}</Pill>
              </div>

              {active ? (
                <div className="live-box">
                  <div className="row-between"><span>{progress?.phase === 'write' ? 'Записва се в Shopify…' : 'Проверява се…'}</span><b>{percent != null ? `${percent}%` : <span className="spinner" />}</b></div>
                  <Progress percent={percent} />
                </div>
              ) : p && !isExpired ? (
                <>
                  {p.summary.changes ? (
                    <div className="lane-big"><b>{fmt(p.summary.changes)}</b><span>промени чакат</span></div>
                  ) : (
                    <div className="lane-big is-ok"><b>✓ Актуално</b><span>{fmt(p.summary.alreadyCorrect)} продукта</span></div>
                  )}
                  <div className="dist" role="img" aria-label={`${p.summary.alreadyCorrect} актуални, ${p.summary.changes} промени, ${p.summary.skipped} пропуснати`}>
                    <span className="is-ok" style={{ width: `${(p.summary.alreadyCorrect / total) * 100}%` }} />
                    <span className="is-change" style={{ width: `${(p.summary.changes / total) * 100}%` }} />
                    <span className="is-skip" style={{ width: `${(p.summary.skipped / total) * 100}%` }} />
                  </div>
                  <dl className="lane-facts">
                    <div><dt><i style={{ background: '#43a86f' }} />Актуални</dt><dd>{fmt(p.summary.alreadyCorrect)}</dd></div>
                    <div><dt><i style={{ background: 'var(--brand)' }} />За промяна</dt><dd>{fmt(p.summary.changes)}</dd></div>
                    <div><dt><i style={{ background: '#d9d9d4' }} />Пропуснати</dt><dd>{fmt(p.summary.skipped)}</dd></div>
                  </dl>
                  {blockedReason ? <p className="lane-hint is-warn">{blockedReason}</p> : null}
                  {needsSetup ? <p className="lane-hint">{fmt(p.setup!.proposedMappings)} продукта още не са свързани с доставчика. Свържете ги веднъж — после се синхронизират автоматично.</p> : null}
                  {p.thresholdExceeded && p.canApply ? <p className="lane-hint is-warn">Голяма промяна (над 40% от продуктите) — ще поискаме изрично потвърждение.</p> : null}
                </>
              ) : result ? (
                <div className="lane-big is-ok"><b>✓ {fmt(result.updated)} обновени</b><span>{result.skipped || result.errors ? `${fmt(result.skipped)} пропуснати · ${fmt(result.errors)} грешки` : 'без грешки'}</span></div>
              ) : (
                <div className="lane-placeholder">
                  {isExpired ? 'Прегледът е изтекъл (валиден е 30 мин). Проверете отново.' : last ? `Последен успешен синхрон ${shortDate(last.finishedAt)} · ${fmt(last.totals.updated)} обновени` : 'Още няма успешен синхрон за този доставчик.'}
                </div>
              )}

              <div className="lane-actions">
                {needsSetup && p && !isExpired ? (
                  <Button variant="primary" disabled={!!busy || !!p.setup!.prerequisites.length} onClick={() => { setDiscovery(p.setup!); setMappingConfirm(true); }}>Свържи {fmt(p.setup!.proposedMappings)}</Button>
                ) : null}
                {p?.canApply && !isExpired ? (
                  <Button variant="primary" disabled={!!busy} onClick={() => openSync([s.key])}>Синхронизирай {fmt(p.summary.changes)}</Button>
                ) : null}
                <Button variant="secondary" disabled={!!busy} onClick={() => void inspect(s.key)}>{p && !isExpired ? 'Провери отново' : 'Провери'}</Button>
              </div>
              {p && !isExpired ? (
                <div className="lane-meta">
                  <button type="button" className="link-btn" disabled={!p.summary.changes} onClick={() => openDetail(s.key, 'change')}>Виж промените</button>
                  <button type="button" className="link-btn" disabled={!problems} onClick={() => openDetail(s.key, 'problems')}>{problems ? `${fmt(problems)} за преглед` : 'Няма проблеми'}</button>
                </div>
              ) : null}
            </article>
          );
        })}
      </section>

      {detail ? (
        <section className="card" id="inv-detail">
          <div className="card-head">
            <div>
              <h2>{detail.source === 'discovery' ? 'Свързване на всички доставчици' : `${names[detail.source]} · подробности`}</h2>
              <p className="card-sub">
                {detail.source === 'discovery'
                  ? `${fmt(discovery?.proposedMappings || 0)} проверени връзки са готови за запис. Наличностите не се променят.`
                  : `Преглед от ${shortDate(previews[detail.source]?.generatedAt)} · валиден до ${shortDate(previews[detail.source]?.expiresAt)}`}
              </p>
            </div>
            <div className="row">
              {detail.source === 'discovery' && discovery ? (
                <>
                  <Button size="sm" icon={<DownloadIcon />} onClick={() => downloadBlob(new Blob([JSON.stringify(discovery, null, 2)], { type: 'application/json' }), 'svarzvane.json')}>JSON</Button>
                  <Button size="sm" variant="primary" disabled={!!busy || !discovery.batches.length || discovery.prerequisites.length > 0 || clock >= new Date(discovery.expiresAt).getTime()} onClick={() => setMappingConfirm(true)}>Запиши връзките</Button>
                </>
              ) : null}
              <Button size="sm" icon={<DownloadIcon />} disabled={!counts.problems} onClick={exportProblems}>Проблеми CSV</Button>
              <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>Затвори</Button>
            </div>
          </div>
          <div className="table-toolbar">
            <div className="chips">
              {(['change', 'problems', 'all'] as DetailTab[]).map((tab) => (
                <button key={tab} type="button" className={`chip${detail.tab === tab ? ' active' : ''}`} onClick={() => { setDetail({ ...detail, tab }); setPage(0); }}>
                  {tab === 'change' ? 'За промяна' : tab === 'problems' ? 'За преглед' : 'Всички'} <span className="chip-count">{fmt(counts[tab])}</span>
                </button>
              ))}
            </div>
            <label className="search">
              <SearchIcon />
              <input value={search} placeholder="Търси продукт или код" aria-label="Търсене" onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
            </label>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Продукт</th><th>Код</th><th className="num">В Shopify</th><th className="num">При доставчика</th><th>Статус</th></tr></thead>
              <tbody>
                {filtered.slice(page * PAGE, (page + 1) * PAGE).map((row) => {
                  const status = outcomes[row.rowId] || row.status;
                  return (
                    <tr key={row.rowId}>
                      <td className="cell-title"><span className="t">{row.shopifyTitle || row.title || '—'}</span><small>{names[row.supplier]}{row.overlap && row.owner ? ` · управлява се от ${names[row.owner]}` : ''}</small></td>
                      <td><span className="mono">{row.currentSku || row.itemCode || '—'}</span></td>
                      <td className="num">{row.currentQuantity ?? '—'}</td>
                      <td className="num">
                        {row.quantity ?? '—'}
                        {row.delta != null && row.delta !== 0 ? <small className={row.delta > 0 ? 'delta-up' : 'delta-down'}>{row.delta > 0 ? '+' : ''}{row.delta}</small> : null}
                      </td>
                      <td>
                        <Pill tone={statusTone[status] || 'neutral'}>{statusLabel[status] || status}</Pill>
                        {row.reason && isProblem(status) ? <small style={{ whiteSpace: 'normal', marginTop: 4 }}>{reasons[row.reason] || row.reason}</small> : null}
                      </td>
                    </tr>
                  );
                })}
                {!filtered.length ? <tr><td colSpan={5} className="empty"><b>Няма редове</b>Сменете филтъра или търсенето.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span>{fmt(filtered.length)} реда · страница {Math.min(page + 1, pages)} от {pages}</span>
            <div className="pager-actions">
              <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((n) => n - 1)}>Назад</Button>
              <Button size="sm" variant="ghost" disabled={page + 1 >= pages} onClick={() => setPage((n) => n + 1)}>Напред</Button>
            </div>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="card-head">
          <div><h2>История</h2><p className="card-sub">Последните записи в Shopify и B2BCenter</p></div>
          <Button size="sm" variant="ghost" icon={<RefreshIcon />} disabled={!!busy} onClick={() => void loadHistory()}>Обнови</Button>
        </div>
        <div className="card-body">
          {historyError ? <div className="notice is-warn"><InfoIcon />{historyError}</div> : null}
          {timeline.length ? (
            <ul className="timeline">
              {timeline.map((item) => (
                <li key={item.key}>
                  <time>{shortDate(item.at)}</time>
                  <span className={`tl-dot ${item.tone}`} />
                  <div className="tl-body">
                    <b>{item.title}</b>
                    <small>{item.detail}</small>
                    {item.examples.length ? (
                      <details>
                        <summary>Примери</summary>
                        {item.examples.slice(0, 6).map((ex) => <p key={ex.variantId}>{ex.title || ex.sku}: {ex.before} → {ex.after}</p>)}
                      </details>
                    ) : null}
                  </div>
                  <span />
                </li>
              ))}
            </ul>
          ) : <p className="muted">Още няма записани операции.</p>}
        </div>
      </section>

      <details className="disclosure">
        <summary><span>Разширени<small>B2BCenter портал и свързване на всички доставчици наведнъж</small></span></summary>
        <div className="disclosure-body">
          <div className="grid grid-2">
            {SUPPLIERS.filter((s) => s.key !== 'symetron').map((s) => {
              const p = portal[s.key];
              return (
                <div key={s.key} className="card card-pad stack">
                  <div className="row-between"><b className="strong">B2BCenter · {s.name}</b>{p ? <Pill tone={p.planned ? 'brand' : 'ok'}>{fmt(p.planned)} промени</Pill> : <Pill>непроверен</Pill>}</div>
                  <p className="muted" style={{ fontSize: 12.5 }}>Наличности в портала за доставчици. {p?.finishedAt ? `Преглед ${shortDate(p.finishedAt)}.` : ''}</p>
                  <div className="row">
                    <Button size="sm" disabled={!!busy} onClick={() => void inspectPortal(s.key)}>Провери</Button>
                    <Button size="sm" variant="primary" disabled={!!busy || !p?.previewToken || !p.planned} onClick={() => { setPortalLarge(false); setPortalConfirm(s.key); }}>Синхронизирай</Button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="muted" style={{ fontSize: 12.5 }}>Symetron в B2BCenter не е активиран.</p>
          <div className="row">
            <Button size="sm" disabled={!!busy} onClick={() => void inspectMappings()}>Прегледай свързването на всички доставчици</Button>
            <span className="muted" style={{ fontSize: 12.5 }}>За обща проверка на припокриванията между каталозите.</span>
          </div>
        </div>
      </details>

      {confirm ? (
        <div className="modal-overlay" onMouseDown={() => setConfirm(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="inv-confirm-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><RefreshIcon /></div>
            <h3 id="inv-confirm-title">Синхронизиране на наличностите</h3>
            <p className="modal-sub">Записват се само количествата. Цени, имена и снимки не се пипат.</p>
            <ul className="summary-list">
              {confirmPreviews.map(({ key, p }) => (
                <li key={key}><span>{names[key]} · {p.location.name}</span><b>{fmt(p.summary.changes)} промени</b></li>
              ))}
              <li><span>Общо</span><b>{fmt(confirmPreviews.reduce((s, x) => s + x.p.summary.changes, 0))}</b></li>
            </ul>
            {confirmPreviews.filter((x) => x.p.thresholdExceeded).map(({ key, p }) => (
              <label key={key} className="check" style={{ marginTop: 12 }}>
                <input type="checkbox" checked={Boolean(approvals[key])} onChange={(e) => setApprovals((prev) => ({ ...prev, [key]: e.target.checked }))} />
                Одобрявам голямата промяна за {names[key]} ({fmt(p.summary.changes)} — над 40% от продуктите)
              </label>
            ))}
            <ul className="check-list">
              <li>Всяка партида проверява отново наличността преди запис</li>
              <li>Ако нещо се промени междувременно, продуктът се пропуска</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setConfirm(null)}>Отказ</Button>
              <Button variant="primary" disabled={confirmBlocked} onClick={() => void confirmSync()}>Синхронизирай</Button>
            </div>
          </div>
        </div>
      ) : null}

      {mappingConfirm && discovery ? (
        <div className="modal-overlay" onMouseDown={() => setMappingConfirm(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="inv-mapping-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><CheckIcon /></div>
            <h3 id="inv-mapping-title">Свързване на {fmt(discovery.proposedMappings)} продукта</h3>
            <p className="modal-sub">{discovery.supplier ? `${names[discovery.supplier]}: ` : ''}всеки продукт в Shopify се запомня към своя код при доставчика. Прави се веднъж — после синхронизацията ги разпознава автоматично.</p>
            <ul className="check-list">
              <li>Наличности, SKU, цени и текстове не се променят</li>
              <li>Несигурните и конфликтните съвпадения се пропускат</li>
              <li>Може да спрете след всяка партида</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setMappingConfirm(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => void saveMappings()}>Свържи продуктите</Button>
            </div>
          </div>
        </div>
      ) : null}

      {portalConfirm ? (
        <div className="modal-overlay" onMouseDown={() => setPortalConfirm(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="inv-portal-title" onMouseDown={(e) => e.stopPropagation()}>
            <h3 id="inv-portal-title">B2BCenter · {names[portalConfirm]}</h3>
            <p className="modal-sub">{fmt(portal[portalConfirm]?.planned || 0)} промени в наличностите на портала.</p>
            {(portal[portalConfirm]?.safety?.plannedChangePct || 0) > (portal[portalConfirm]?.safety?.maxChangePct || 40) ? (
              <label className="check"><input type="checkbox" checked={portalLarge} onChange={(e) => setPortalLarge(e.target.checked)} />Одобрявам промяна на над 40% от наличностите</label>
            ) : null}
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setPortalConfirm(null)}>Отказ</Button>
              <Button variant="primary" disabled={(portal[portalConfirm]?.safety?.plannedChangePct || 0) > (portal[portalConfirm]?.safety?.maxChangePct || 40) && !portalLarge} onClick={() => void applyPortal()}>Синхронизирай</Button>
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
