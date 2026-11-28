import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AutomationIcon, InventoryIcon, MissingIcon, PricesIcon, SkuIcon, TranslateIcon } from '../components/layout/NavIcons';
import { AlertIcon, CheckIcon, EyeOffIcon, LayersIcon, RefreshIcon, SearchIcon, UploadIcon } from '../components/ui/Icons';
import { getJournal, undoJournal } from '../lib/api';
import { fmt, navigate, SUPPLIER_NAMES } from '../lib/format';
import type { JournalEntry, JournalType } from '../lib/types';

type Group = 'all' | 'inventory' | 'prices' | 'catalog' | 'translate' | 'sku' | 'automation';
const GROUPS: Array<{ key: Group; label: string; types: JournalType[] }> = [
  { key: 'all', label: 'Всички', types: [] },
  { key: 'inventory', label: 'Наличности', types: ['inventory', 'mapping'] },
  { key: 'prices', label: 'Цени', types: ['prices', 'prices-undo'] },
  { key: 'catalog', label: 'Продукти', types: ['upload', 'publish', 'hide'] },
  { key: 'translate', label: 'Преводи', types: ['translate'] },
  { key: 'sku', label: 'SKU', types: ['sku'] },
  { key: 'automation', label: 'Автоматизация', types: ['automation', 'settings'] },
];
const ICON: Record<JournalType, ReactNode> = {
  inventory: <InventoryIcon />, mapping: <LayersIcon />, prices: <PricesIcon />, 'prices-undo': <PricesIcon />, upload: <UploadIcon />, publish: <UploadIcon />,
  hide: <EyeOffIcon />, translate: <TranslateIcon />, sku: <SkuIcon />, automation: <AutomationIcon />, settings: <AutomationIcon />,
};

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Днес';
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера';
  return d.toLocaleDateString('bg-BG', { weekday: 'long', day: 'numeric', month: 'long' });
}
const time = (iso: string) => new Date(iso).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' });

export function JournalPage() {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [group, setGroup] = useState<Group>('all');
  const [supplier, setSupplier] = useState('');
  const [search, setSearch] = useState('');
  const [undo, setUndo] = useState<JournalEntry | null>(null);
  const [undoing, setUndoing] = useState(false);

  async function load() {
    setError('');
    try { setEntries((await getJournal()).entries); }
    catch (err) { setError(err instanceof Error ? err.message : 'Журналът не се зареди.'); }
  }
  useEffect(() => { void load(); }, []);

  const filtered = useMemo(() => {
    const types = GROUPS.find((g) => g.key === group)?.types || [];
    const q = search.trim().toLocaleLowerCase();
    return (entries || []).filter((e) => (!types.length || types.includes(e.type)) && (!supplier || e.supplier === supplier) && (!q || `${e.title} ${e.detail}`.toLocaleLowerCase().includes(q)));
  }, [entries, group, supplier, search]);

  const byDay = useMemo(() => {
    const out: Array<{ day: string; items: JournalEntry[] }> = [];
    for (const e of filtered) {
      const day = dayLabel(e.at);
      if (!out.length || out[out.length - 1].day !== day) out.push({ day, items: [] });
      out[out.length - 1].items.push(e);
    }
    return out;
  }, [filtered]);

  const week = useMemo(() => {
    const since = Date.now() - 7 * 86_400_000;
    const recent = (entries || []).filter((e) => new Date(e.at).getTime() >= since);
    const sum = (types: JournalType[]) => recent.filter((e) => types.includes(e.type)).reduce((s, e) => s + e.counts.ok, 0);
    return { ops: recent.length, stock: sum(['inventory']), prices: sum(['prices']), products: sum(['upload', 'publish']), translated: sum(['translate']) };
  }, [entries]);

  async function confirmUndo() {
    if (!undo) return;
    setUndoing(true); setError(''); setNotice('');
    try {
      const { totals } = await undoJournal(undo.id);
      setNotice(`Върнати са ${fmt(totals.ok)} цени${totals.skipped ? ` · ${fmt(totals.skipped)} пропуснати, защото са сменени след това` : ''}${totals.failed ? ` · ${fmt(totals.failed)} грешки` : ''}.`);
      setUndo(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Връщането не бе изпълнено.');
    } finally {
      setUndoing(false);
    }
  }

  return (
    <DashboardLayout
      active="journal"
      title="Журнал"
      subtitle="Всичко, което е променено в магазина — от вас или от автоматизацията"
      actions={<Button variant="secondary" icon={<RefreshIcon />} onClick={() => void load()}>Обнови</Button>}
    >
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      {notice ? <div className="notice is-ok"><CheckIcon />{notice}</div> : null}

      <div className="kpi-grid">
        <div className="kpi"><span className="kpi-label">Операции · 7 дни</span><span className="kpi-value">{entries ? fmt(week.ops) : '—'}</span></div>
        <div className="kpi is-ok"><span className="kpi-label"><span className="kpi-ico"><InventoryIcon /></span>Обновени наличности</span><span className="kpi-value">{entries ? fmt(week.stock) : '—'}</span></div>
        <div className="kpi is-brand"><span className="kpi-label"><span className="kpi-ico"><PricesIcon /></span>Сменени цени</span><span className="kpi-value">{entries ? fmt(week.prices) : '—'}</span></div>
        <div className="kpi is-info"><span className="kpi-label"><span className="kpi-ico"><MissingIcon /></span>Нови / публикувани</span><span className="kpi-value">{entries ? fmt(week.products) : '—'}</span></div>
        <div className="kpi"><span className="kpi-label"><span className="kpi-ico"><TranslateIcon /></span>Преведени</span><span className="kpi-value">{entries ? fmt(week.translated) : '—'}</span></div>
      </div>

      <section className="card">
        <div className="table-toolbar">
          <div className="chips">
            {GROUPS.map((g) => <button key={g.key} type="button" className={`chip${group === g.key ? ' active' : ''}`} onClick={() => setGroup(g.key)}>{g.label}</button>)}
          </div>
          <div className="row">
            <select className="input" style={{ width: 150, height: 32 }} value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Доставчик">
              <option value="">Всички доставчици</option>
              {Object.entries(SUPPLIER_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <label className="search"><SearchIcon /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Търси в журнала" aria-label="Търсене" /></label>
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: 0 }}>
          {!entries ? <div style={{ paddingTop: 16 }}><Progress text="Зарежда се историята…" /></div> : null}
          {entries && !filtered.length ? <div className="empty-state"><b>Няма записи</b><p>Тук ще се появява всяка операция: синхрон, цени, качени продукти, преводи.</p></div> : null}
          {byDay.map(({ day, items }) => (
            <div key={day}>
              <p className="journal-day">{day}</p>
              {items.map((e) => (
                <div key={e.id} className="j-item">
                  <span className={`j-ico t-${e.type}`}>{ICON[e.type]}</span>
                  <div className="j-body" style={{ minWidth: 0 }}>
                    <b>{e.title}</b>
                    <div className="j-meta">
                      {e.supplier ? <Pill tone="outline">{SUPPLIER_NAMES[e.supplier]}</Pill> : null}
                      {e.source === 'automation' ? <Pill tone="info">автоматично</Pill> : null}
                      {e.counts.ok ? <span>{fmt(e.counts.ok)} успешни</span> : null}
                      {e.counts.skipped ? <span>· {fmt(e.counts.skipped)} пропуснати</span> : null}
                      {e.counts.failed ? <span style={{ color: 'var(--err-text)' }}>· {fmt(e.counts.failed)} {e.type === 'automation' ? 'проблема' : 'грешки'}</span> : null}
                      {e.detail ? <span>· {e.detail}</span> : null}
                    </div>
                    {e.examples.length ? (
                      <details>
                        <summary>Примери</summary>
                        <ul className="j-examples">
                          {e.examples.map((x, i) => <li key={i}><span>{x.label}</span><span>{x.before ? <><span className="strike">{x.before}</span> → </> : null}<b className="strong">{x.after}</b></span></li>)}
                        </ul>
                      </details>
                    ) : null}
                  </div>
                  <div className="j-side">
                    <time>{time(e.at)}</time>
                    {e.undo?.status === 'available' ? <Button size="sm" variant="danger" onClick={() => setUndo(e)}>Върни</Button> : null}
                    {e.undo?.status === 'done' ? <Pill>върнато</Pill> : null}
                    {e.link ? <button type="button" className="link-btn" onClick={() => navigate(e.link!)}>Отвори</button> : null}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {undo ? (
        <div className="modal-overlay" onMouseDown={() => !undoing && setUndo(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="undo-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><PricesIcon /></div>
            <h3 id="undo-title">Да върна ли старите цени?</h3>
            <p className="modal-sub">{undo.title} · {fmt(undo.undo?.items || 0)} продукта · {new Date(undo.at).toLocaleString('bg-BG')}</p>
            <ul className="check-list">
              <li>Връща се само цена, която още е такава, каквато я записахме</li>
              <li className="no">Цени, сменени след това (ръчно или с нова операция), не се пипат</li>
            </ul>
            {undoing ? <div style={{ marginTop: 12 }}><Progress text="Връщат се цените…" /></div> : null}
            <div className="modal-actions">
              <Button variant="ghost" disabled={undoing} onClick={() => setUndo(null)}>Отказ</Button>
              <Button variant="primary" disabled={undoing} onClick={() => void confirmUndo()}>Върни цените</Button>
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
