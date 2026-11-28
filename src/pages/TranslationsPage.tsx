import { useEffect, useMemo, useRef, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Switch } from '../components/ui/Switch';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, CheckIcon, InfoIcon, RefreshIcon, SearchIcon, SparkIcon } from '../components/ui/Icons';
import { addJournal, applyTranslations, getTranslationStatus, getUntranslated, translateProducts } from '../lib/api';
import { ago, fmt } from '../lib/format';
import type { QualityRow, TranslationProposal } from '../lib/types';

type Edit = { include: boolean; title: string; descriptionHtml: string; showHtml: boolean };
const TRANSLATE_BATCH = 5;
const APPLY_BATCH = 25;
const MAX_SELECT = 50;
const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function TranslationsPage() {
  const [status, setStatus] = useState<{ configured: boolean; model: string } | null>(null);
  const [data, setData] = useState<{ generatedAt: string; total: number; drafts: number; rows: QualityRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<'DRAFT' | 'ACTIVE' | 'all'>('DRAFT');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [proposals, setProposals] = useState<TranslationProposal[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [working, setWorking] = useState<{ label: string; done: number; total: number } | null>(null);
  const [publish, setPublish] = useState(true);
  const [done, setDone] = useState<Set<string>>(() => new Set());
  const stop = useRef(false);

  async function load(fresh = false) {
    setLoading(true); setError('');
    try { setData(await getUntranslated(fresh)); }
    catch (err) { setError(err instanceof Error ? err.message : 'Списъкът не се зареди.'); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    getTranslationStatus().then(setStatus).catch(() => setStatus({ configured: false, model: '' }));
    void load(false);
  }, []);

  const rows = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return (data?.rows || []).filter((r) => !done.has(r.id) && (filter === 'all' || r.status === filter) && (!q || r.title.toLocaleLowerCase().includes(q)));
  }, [data, filter, search, done]);
  const visible = rows.slice(0, 200);
  const counts = useMemo(() => ({
    DRAFT: (data?.rows || []).filter((r) => r.status === 'DRAFT' && !done.has(r.id)).length,
    ACTIVE: (data?.rows || []).filter((r) => r.status === 'ACTIVE' && !done.has(r.id)).length,
    all: (data?.rows || []).filter((r) => !done.has(r.id)).length,
  }), [data, done]);

  function toggle(id: string) {
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id); else if (n.size < MAX_SELECT) n.add(id);
      return n;
    });
  }

  async function runTranslate() {
    const ids = Array.from(selected);
    stop.current = false;
    setError(''); setNotice(''); setProposals([]); setEdits({});
    setWorking({ label: 'Превежда се', done: 0, total: ids.length });
    const all: TranslationProposal[] = [];
    try {
      for (let i = 0; i < ids.length; i += TRANSLATE_BATCH) {
        if (stop.current) break;
        const r = await translateProducts(ids.slice(i, i + TRANSLATE_BATCH));
        all.push(...r.results);
        setProposals([...all]);
        setEdits((prev) => ({ ...prev, ...Object.fromEntries(r.results.filter((p) => p.translation).map((p) => [p.productId, { include: p.status === 'ok', title: p.translation!.title, descriptionHtml: p.translation!.descriptionHtml, showHtml: false }])) }));
        setWorking({ label: 'Превежда се', done: Math.min(ids.length, i + TRANSLATE_BATCH), total: ids.length });
      }
      window.setTimeout(() => document.getElementById('review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Преводът спря.');
    } finally {
      setWorking(null);
    }
  }

  const included = proposals.filter((p) => p.translation && edits[p.productId]?.include && edits[p.productId].title.trim());

  async function runApply() {
    setError(''); setNotice('');
    const items = included.map((p) => ({ productId: p.productId, title: edits[p.productId].title, descriptionHtml: edits[p.productId].descriptionHtml, seoTitle: p.translation!.seoTitle, seoDescription: p.translation!.seoDescription, expectedTitle: p.original.title }));
    setWorking({ label: 'Записва се в Shopify', done: 0, total: items.length });
    const totals = { ok: 0, skipped: 0, failed: 0 };
    const examples: Array<{ label: string; before: string; after: string }> = [];
    const saved = new Set<string>();
    try {
      for (let i = 0; i < items.length; i += APPLY_BATCH) {
        const r = await applyTranslations(items.slice(i, i + APPLY_BATCH), publish);
        totals.ok += r.counts.ok; totals.skipped += r.counts.skipped; totals.failed += r.counts.failed;
        for (const x of r.results) if (x.status === 'success') { saved.add(x.productId); if (examples.length < 8) examples.push({ label: '', before: x.before || '', after: x.after || '' }); }
        setWorking({ label: 'Записва се в Shopify', done: Math.min(items.length, i + APPLY_BATCH), total: items.length });
        if (r.counts.failed) break;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Записът спря.');
    } finally {
      setWorking(null);
      setDone((prev) => new Set([...prev, ...saved]));
      setProposals((prev) => prev.filter((p) => !saved.has(p.productId)));
      setSelected(new Set());
      setNotice(`${fmt(totals.ok)} превода са записани${publish ? ' и публикувани' : ''}${totals.skipped ? ` · ${fmt(totals.skipped)} пропуснати (сменени междувременно)` : ''}${totals.failed ? ` · ${fmt(totals.failed)} грешки` : ''}.`);
      if (totals.ok) void addJournal({ type: 'translate', title: `Преведени ${totals.ok} продукта${publish ? ' и публикувани' : ''}`, detail: `Модел ${status?.model}`, counts: totals, examples, link: '/translations' });
    }
  }

  const setEdit = (id: string, patch: Partial<Edit>) => setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  return (
    <DashboardLayout
      active="translations"
      title="Преводи с AI"
      subtitle="Заглавия и описания на английски или гръцки → български, с преглед преди запис"
      actions={<Button variant="secondary" icon={<RefreshIcon />} disabled={loading || !!working} onClick={() => void load(true)}>Провери отново</Button>}
    >
      {status && !status.configured ? (
        <div className="notice is-warn"><AlertIcon /><span>Преводите не са включени. Добавете <b>OPENROUTER_API_KEY</b> във Vercel → Settings → Environment Variables (същият ключ като в локалния .env) и направете Redeploy.</span></div>
      ) : null}
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      {notice ? <div className="notice is-ok"><CheckIcon />{notice}</div> : null}

      <div className="kpi-grid">
        <div className="kpi is-brand"><span className="kpi-label"><span className="kpi-ico"><SparkIcon /></span>За превод</span><span className="kpi-value">{data ? fmt(counts.all) : '—'}</span><span className="kpi-foot">{data ? `проверено ${ago(data.generatedAt)}` : 'зарежда…'}</span></div>
        <div className="kpi is-info"><span className="kpi-label"><span className="kpi-ico"><InfoIcon /></span>Чернови</span><span className="kpi-value">{data ? fmt(counts.DRAFT) : '—'}</span><span className="kpi-foot">напр. качени от „Липсващи продукти“</span></div>
        <div className="kpi is-warn"><span className="kpi-label"><span className="kpi-ico"><AlertIcon /></span>Активни непреведени</span><span className="kpi-value">{data ? fmt(counts.ACTIVE) : '—'}</span><span className="kpi-foot">виждат се от клиентите</span></div>
        <div className="kpi"><span className="kpi-label"><span className="kpi-ico"><SparkIcon /></span>Модел</span><span className="kpi-value" style={{ fontSize: 16 }}>{status?.model || '—'}</span><span className="kpi-foot">≈ под 1 стотинка на продукт</span></div>
      </div>

      {working ? <div className="card card-pad stack"><div className="row-between"><b className="strong">{working.label}…</b><span className="muted">{fmt(working.done)} / {fmt(working.total)}</span></div><Progress percent={Math.round((working.done / Math.max(1, working.total)) * 100)} />{working.label === 'Превежда се' ? <div><Button size="sm" variant="ghost" onClick={() => { stop.current = true; }}>Спри след текущите</Button></div> : null}</div> : null}

      {proposals.length ? (
        <section className="card" id="review">
          <div className="card-head">
            <div><h2>Преглед на преводите</h2><p className="card-sub">Редактирайте при нужда. Записват се само отметнатите.</p></div>
            <div className="row">
              <span className="muted" style={{ fontSize: 13 }}>Публикувай черновите</span>
              <Switch checked={publish} label="Публикувай след превод" onChange={setPublish} />
            </div>
          </div>
          {proposals.map((p) => {
            const e = edits[p.productId];
            return (
              <div key={p.productId} className="tr-card">
                <div className="row-between">
                  <label className="check"><input type="checkbox" checked={!!e?.include} disabled={!p.translation} onChange={() => setEdit(p.productId, { include: !e?.include })} /><b className="strong">{e?.title || p.original.title}</b></label>
                  <div className="row">
                    {p.status === 'failed' ? <Pill tone="err">Грешка: {p.error}</Pill> : null}
                    {p.translation?.problems.map((x) => <Pill key={x} tone="warn">{x}</Pill>)}
                    {p.status === 'ok' ? <Pill tone="ok">Готов</Pill> : null}
                    {p.productStatus === 'DRAFT' ? <Pill tone="info">Чернова</Pill> : null}
                  </div>
                </div>
                {p.translation && e ? (
                  <div className="tr-grid">
                    <div className="tr-col">
                      <h4>Оригинал</h4>
                      <div className="tr-title">{p.original.title}</div>
                      {p.original.descriptionHtml ? <div className="tr-desc">{textOf(p.original.descriptionHtml)}</div> : <span className="muted">без описание</span>}
                    </div>
                    <div className="tr-col">
                      <h4>Български</h4>
                      <input className="input" value={e.title} aria-label="Преведено заглавие" onChange={(ev) => setEdit(p.productId, { title: ev.target.value })} />
                      {e.showHtml ? (
                        <textarea value={e.descriptionHtml} aria-label="Преведено описание (HTML)" onChange={(ev) => setEdit(p.productId, { descriptionHtml: ev.target.value })} />
                      ) : e.descriptionHtml ? <div className="tr-desc">{textOf(e.descriptionHtml)}</div> : <span className="muted">без описание</span>}
                      {e.descriptionHtml ? <button type="button" className="link-btn" onClick={() => setEdit(p.productId, { showHtml: !e.showHtml })}>{e.showHtml ? 'Скрий HTML' : 'Редактирай описанието'}</button> : null}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}

      <section className="card">
        <div className="table-toolbar">
          <div className="chips">
            {(['DRAFT', 'ACTIVE', 'all'] as const).map((f) => <button key={f} type="button" className={`chip${filter === f ? ' active' : ''}`} onClick={() => setFilter(f)}>{f === 'DRAFT' ? 'Чернови' : f === 'ACTIVE' ? 'Активни' : 'Всички'} <span className="chip-count">{fmt(counts[f])}</span></button>)}
          </div>
          <div className="row">
            <label className="search"><SearchIcon /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Търси" aria-label="Търсене" /></label>
            <Button size="sm" variant="ghost" disabled={!visible.length} onClick={() => setSelected(new Set(visible.slice(0, MAX_SELECT).map((r) => r.id)))}>Избери първите {Math.min(MAX_SELECT, visible.length)}</Button>
          </div>
        </div>
        {loading && !data ? <div className="card-body"><Progress text="Проверяват се заглавията на всички продукти…" /></div> : null}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th className="col-check" /><th className="col-thumb" /><th>Продукт</th><th>Нужно</th><th>Статус</th></tr></thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id} className={selected.has(r.id) ? 'is-selected' : ''}>
                  <td className="col-check"><input type="checkbox" aria-label={`Избери ${r.title}`} checked={selected.has(r.id)} disabled={!selected.has(r.id) && selected.size >= MAX_SELECT} onChange={() => toggle(r.id)} /></td>
                  <td className="col-thumb">{r.image ? <img className="thumb" src={r.image} alt="" loading="lazy" /> : <span className="thumb is-empty">няма</span>}</td>
                  <td className="cell-title"><span className="t" title={r.title}>{r.title}</span><small>{r.vendor}{r.type ? ` · ${r.type}` : ''}</small></td>
                  <td><div className="chips">{r.needsTitle ? <Pill tone="warn">Заглавие</Pill> : null}{r.needsDescription ? <Pill tone="warn">Описание</Pill> : null}</div></td>
                  <td><Pill tone={r.status === 'ACTIVE' ? 'ok' : 'info'}>{r.status === 'ACTIVE' ? 'Активен' : r.status === 'DRAFT' ? 'Чернова' : r.status}</Pill></td>
                </tr>
              ))}
              {data && !visible.length ? <tr><td colSpan={5} className="empty"><b>Всичко е преведено</b>Няма продукти с чужд текст в този филтър.</td></tr> : null}
            </tbody>
          </table>
        </div>
        {rows.length > visible.length ? <div className="pager"><span>Показани са първите 200 от {fmt(rows.length)}. Използвайте търсенето.</span></div> : null}
      </section>

      {selected.size && !working && !proposals.length ? (
        <div className="actionbar">
          <div><b>{fmt(selected.size)} избрани</b><small>до {MAX_SELECT} наведнъж · нищо не се записва преди преглед</small></div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Изчисти</Button>
            <Button size="sm" variant="primary" icon={<SparkIcon />} disabled={!status?.configured} onClick={() => void runTranslate()}>Преведи {fmt(selected.size)}</Button>
          </div>
        </div>
      ) : null}
      {proposals.length && !working ? (
        <div className="actionbar">
          <div><b>{fmt(included.length)} превода за запис</b><small>{publish ? 'черновите ще бъдат публикувани' : 'статусът не се променя'}</small></div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => { setProposals([]); setEdits({}); }}>Откажи</Button>
            <Button size="sm" variant="primary" disabled={!included.length} onClick={() => void runApply()}>Запиши {fmt(included.length)}</Button>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
