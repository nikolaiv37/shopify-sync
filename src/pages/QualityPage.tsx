import { useEffect, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, CheckIcon, ExternalIcon, EyeOffIcon, RefreshIcon, SearchIcon, UploadIcon } from '../components/ui/Icons';
import { addJournal, getQualityList, getQualitySummary, setQualityStatus } from '../lib/api';
import { ago, eur, fmt, navigate } from '../lib/format';
import type { QualityIssue, QualityList, QualitySummary } from '../lib/types';

const ORDER: QualityIssue[] = ['no-image', 'no-description', 'untranslated', 'no-type', 'zero-price', 'compare-issue', 'short-description', 'no-tags', 'draft', 'out-of-stock'];
const HINT: Record<QualityIssue, string> = {
  'no-image': 'Продукт без снимка почти не се продава',
  'no-description': 'Без текст за клиента и за Google',
  untranslated: 'Заглавието не е на български',
  'no-type': 'Не попада в колекциите по тип',
  'zero-price': 'Цена 0 € — грешка при въвеждане',
  'compare-issue': 'Намалението не се показва',
  'short-description': 'Под 80 символа описание',
  'no-tags': 'Без филтри в магазина',
  draft: 'Чакат преглед и публикуване',
  'out-of-stock': 'Видими, но не могат да се купят',
};
const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Активен', DRAFT: 'Чернова', ARCHIVED: 'Архивиран' };
const BATCH = 50;

export function QualityPage() {
  const [summary, setSummary] = useState<QualitySummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState<QualityIssue>('no-image');
  const [status, setStatus] = useState<'all' | 'ACTIVE' | 'DRAFT'>('ACTIVE');
  const [vendor, setVendor] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<QualityList | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [confirm, setConfirm] = useState<'ACTIVE' | 'DRAFT' | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');
  const LIMIT = 50;

  async function loadSummary(fresh = false) {
    setLoading(true); setError('');
    try { setSummary(await getQualitySummary(fresh)); }
    catch (err) { setError(err instanceof Error ? err.message : 'Проверката не бе изпълнена.'); }
    finally { setLoading(false); }
  }
  async function loadList(nextOffset = offset) {
    setListLoading(true);
    try { setList(await getQualityList({ issue, status, vendor, search, offset: nextOffset, limit: LIMIT })); }
    catch (err) { setError(err instanceof Error ? err.message : 'Списъкът не се зареди.'); }
    finally { setListLoading(false); }
  }
  useEffect(() => { void loadSummary(false); }, []);
  useEffect(() => {
    if (!summary) return;
    setOffset(0); setSelected(new Set());
    const t = window.setTimeout(() => void loadList(0), search ? 250 : 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, issue, status, vendor, search]);

  function pickIssue(next: QualityIssue) {
    setIssue(next);
    setStatus(next === 'draft' ? 'DRAFT' : 'ACTIVE');
  }

  async function changeStatus() {
    const target = confirm;
    if (!target) return;
    setConfirm(null); setError(''); setNotice('');
    const ids = Array.from(selected);
    let ok = 0, failed = 0;
    setProgress({ done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        const r = await setQualityStatus(ids.slice(i, i + BATCH), target);
        ok += r.counts.ok; failed += r.counts.failed;
        setProgress({ done: Math.min(ids.length, i + BATCH), total: ids.length });
        if (r.counts.failed) break;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Операцията спря.');
    } finally {
      setProgress(null);
      setSelected(new Set());
      setNotice(`${fmt(ok)} продукта ${target === 'ACTIVE' ? 'са публикувани' : 'са скрити (чернова)'}${failed ? ` · ${fmt(failed)} грешки` : ''}.`);
      if (ok) void addJournal({ type: target === 'ACTIVE' ? 'publish' : 'hide', title: target === 'ACTIVE' ? `Публикувани ${ok} продукта` : `Скрити ${ok} продукта`, detail: `От Качество на каталога · ${summary?.issues[issue]?.label || ''}`, counts: { ok, failed }, link: '/quality' });
      await loadSummary(false);
    }
  }

  const adminUrl = (id: string) => (summary?.storeHandle ? `https://admin.shopify.com/store/${summary.storeHandle}/products/${id.split('/').pop()}` : null);
  const ringTone = !summary ? 'var(--ok)' : summary.score >= 85 ? 'var(--ok)' : summary.score >= 65 ? 'var(--warn)' : 'var(--err)';
  const worst = summary ? ORDER.filter((k) => summary.issues[k]?.critical).sort((a, b) => summary.activeCounts[b] - summary.activeCounts[a])[0] : null;
  const pageIds = list?.rows.map((r) => r.id) || [];
  const allPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const selectedRows = list?.rows.filter((r) => selected.has(r.id)) || [];

  return (
    <DashboardLayout
      active="quality"
      title="Качество на каталога"
      subtitle="Продукти, които губят продажби: без снимки, текст, превод или правилна цена"
      actions={<Button variant="secondary" icon={<RefreshIcon />} disabled={loading} onClick={() => void loadSummary(true)}>{loading ? 'Проверява се…' : 'Провери отново'}</Button>}
    >
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      {notice ? <div className="notice is-ok"><CheckIcon />{notice}</div> : null}
      {!summary ? (
        <div className="card card-pad stack"><Progress text="Проверяват се всички продукти в магазина (до минута)…" /><div className="issue-grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton" style={{ height: 96 }} />)}</div></div>
      ) : (
        <>
          <section className="card card-pad">
            <div className="row" style={{ gap: 24, alignItems: 'center' }}>
              <div className="score-ring" style={{ ['--p' as string]: summary.score, ['--c' as string]: ringTone }}><span><b>{summary.score}</b><small>от 100</small></span></div>
              <div style={{ flex: 1, minWidth: 240 }}>
                <h2 style={{ fontSize: 20 }}>{summary.score >= 85 ? 'Каталогът е в добра форма' : summary.score >= 65 ? 'Добре, с няколко неща за оправяне' : 'Каталогът има нужда от внимание'}</h2>
                <p className="muted" style={{ marginTop: 4 }}>{fmt(summary.healthyActive)} от {fmt(summary.active)} активни продукта нямат сериозен проблем.{worst && summary.activeCounts[worst] ? ` Най-голямото: ${fmt(summary.activeCounts[worst])} ${summary.issues[worst].label.toLowerCase()}.` : ''}</p>
                <div className="row" style={{ marginTop: 10 }}>
                  <Pill tone="ok">{fmt(summary.active)} активни</Pill>
                  <Pill tone="info">{fmt(summary.drafts)} чернови</Pill>
                  {summary.archived ? <Pill>{fmt(summary.archived)} архивирани</Pill> : null}
                  <span className="muted" style={{ fontSize: 12.5 }}>Проверено {ago(summary.generatedAt)}</span>
                </div>
              </div>
              <div className="stack" style={{ gap: 6, minWidth: 220 }}>
                {summary.vendors.slice(0, 4).map((v) => (
                  <div key={v.vendor} className="margin-bar"><span><span className="muted" style={{ fontSize: 12 }}>{v.vendor}</span><span className="track" style={{ display: 'block', marginTop: 3 }}><span style={{ width: `${v.active ? (v.healthy / v.active) * 100 : 0}%` }} /></span></span><b className="num">{v.active ? Math.round((v.healthy / v.active) * 100) : 0}</b></div>
                ))}
              </div>
            </div>
          </section>

          <section className="issue-grid">
            {ORDER.map((key) => {
              const meta = summary.issues[key];
              const value = key === 'draft' ? summary.counts[key] : summary.activeCounts[key];
              const base = key === 'draft' ? summary.products : summary.active;
              return (
                <button key={key} type="button" className={`issue-card${issue === key ? ' active' : ''}${meta.critical ? ' is-critical' : key === 'draft' ? ' is-info' : ''}`} onClick={() => pickIssue(key)}>
                  <span className="ic-top">{meta.label}{meta.critical && value ? <Pill tone="err">важно</Pill> : null}</span>
                  <span className="ic-value">{fmt(value)}</span>
                  <span className="ic-bar"><span style={{ width: `${base ? Math.max(value ? 2 : 0, (value / base) * 100) : 0}%` }} /></span>
                  <span className="muted" style={{ fontSize: 12 }}>{HINT[key]}</span>
                </button>
              );
            })}
          </section>

          <section className="card">
            <div className="card-head">
              <div><h2>{summary.issues[issue].label}</h2><p className="card-sub">{HINT[issue]}{list ? ` · ${fmt(list.total)} продукта` : ''}</p></div>
              {issue === 'untranslated' ? <Button size="sm" variant="secondary" onClick={() => navigate('/translations')}>Преведи с AI</Button> : null}
            </div>
            <div className="table-toolbar">
              <div className="row">
                <div className="chips">
                  {(['ACTIVE', 'DRAFT', 'all'] as const).map((s) => <button key={s} type="button" className={`chip${status === s ? ' active' : ''}`} onClick={() => setStatus(s)}>{s === 'all' ? 'Всички' : s === 'ACTIVE' ? 'Активни' : 'Чернови'}</button>)}
                </div>
                <select className="input" style={{ width: 170, height: 32 }} value={vendor} onChange={(e) => setVendor(e.target.value)} aria-label="Vendor">
                  <option value="">Всички vendors</option>
                  {summary.vendors.map((v) => <option key={v.vendor} value={v.vendor}>{v.vendor} ({fmt(v.products)})</option>)}
                </select>
              </div>
              <div className="row">
                <label className="search"><SearchIcon /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Име или handle" aria-label="Търсене" /></label>
                {list?.ids && list.ids.length > pageIds.length ? <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(list.ids!))}>Избери всички {fmt(list.ids.length)}</Button> : null}
              </div>
            </div>
            {listLoading && !list ? <div className="card-body"><Progress /></div> : null}
            <div className="table-wrap">
              <table className="table">
                <thead><tr>
                  <th className="col-check"><input type="checkbox" aria-label="Избери страницата" checked={allPage} disabled={!pageIds.length} onChange={() => setSelected((cur) => { const n = new Set(cur); pageIds.forEach((id) => (allPage ? n.delete(id) : n.add(id))); return n; })} /></th>
                  <th className="col-thumb" /><th>Продукт</th><th>Статус</th><th className="num">Цена</th><th className="num">Наличност</th><th>Проблеми</th><th />
                </tr></thead>
                <tbody>
                  {(list?.rows || []).map((r) => (
                    <tr key={r.id} className={selected.has(r.id) ? 'is-selected' : ''}>
                      <td className="col-check"><input type="checkbox" aria-label={`Избери ${r.title}`} checked={selected.has(r.id)} onChange={() => setSelected((cur) => { const n = new Set(cur); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                      <td className="col-thumb">{r.image ? <img className="thumb" src={r.image} alt="" loading="lazy" /> : <span className="thumb is-empty">няма</span>}</td>
                      <td className="cell-title"><span className="t" title={r.title}>{r.title}</span><small>{r.vendor}{r.type ? ` · ${r.type}` : ''}{r.description ? ` · „${r.description.slice(0, 60)}…“` : ''}</small></td>
                      <td><Pill tone={r.status === 'ACTIVE' ? 'ok' : r.status === 'DRAFT' ? 'info' : 'neutral'}>{STATUS_LABEL[r.status] || r.status}</Pill></td>
                      <td className="num">{eur(r.price)}{r.compareAt ? <small className="strike">{eur(r.compareAt)}</small> : null}</td>
                      <td className="num">{r.inventory > 0 ? fmt(r.inventory) : <span className="faint">0</span>}</td>
                      <td><div className="chips">{r.issues.filter((i) => i !== issue).slice(0, 3).map((i) => <Pill key={i} tone={summary.issues[i]?.critical ? 'warn' : 'neutral'}>{summary.issues[i]?.label}</Pill>)}</div></td>
                      <td className="cell-actions">{adminUrl(r.id) ? <a className="link-btn" href={adminUrl(r.id)!} target="_blank" rel="noreferrer">Shopify <ExternalIcon size={12} /></a> : null}</td>
                    </tr>
                  ))}
                  {list && !list.rows.length ? <tr><td colSpan={8} className="empty"><b>Няма продукти тук</b>Чудесно — или сменете филтъра.</td></tr> : null}
                </tbody>
              </table>
            </div>
            {list ? (
              <div className="pager">
                <span>{list.total ? `${fmt(list.offset + 1)}–${fmt(list.offset + list.rows.length)} от ${fmt(list.total)}` : '0 продукта'}{listLoading ? ' · зарежда…' : ''}</span>
                <div className="pager-actions">
                  <Button size="sm" variant="ghost" disabled={offset === 0 || listLoading} onClick={() => { const o = Math.max(0, offset - LIMIT); setOffset(o); void loadList(o); }}>Назад</Button>
                  <Button size="sm" variant="ghost" disabled={offset + LIMIT >= list.total || listLoading} onClick={() => { const o = offset + LIMIT; setOffset(o); void loadList(o); }}>Напред</Button>
                </div>
              </div>
            ) : null}
          </section>

          {progress ? <div className="card card-pad"><Progress percent={Math.round((progress.done / progress.total) * 100)} text={`Обработват се ${fmt(progress.done)} от ${fmt(progress.total)}…`} /></div> : null}

          {selected.size && !progress ? (
            <div className="actionbar">
              <div><b>{fmt(selected.size)} избрани</b><small>{selectedRows.filter((r) => r.status === 'DRAFT').length ? `${selectedRows.filter((r) => r.status === 'DRAFT').length} чернови на тази страница` : ''}</small></div>
              <div className="row">
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Изчисти</Button>
                <Button size="sm" variant="secondary" icon={<EyeOffIcon />} onClick={() => setConfirm('DRAFT')}>Скрий</Button>
                <Button size="sm" variant="primary" icon={<UploadIcon />} onClick={() => setConfirm('ACTIVE')}>Публикувай</Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {confirm ? (
        <div className="modal-overlay" onMouseDown={() => setConfirm(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="q-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon">{confirm === 'ACTIVE' ? <UploadIcon /> : <EyeOffIcon />}</div>
            <h3 id="q-title">{confirm === 'ACTIVE' ? `Да публикувам ли ${fmt(selected.size)} продукта?` : `Да скрия ли ${fmt(selected.size)} продукта?`}</h3>
            <p className="modal-sub">{confirm === 'ACTIVE' ? 'Ще станат видими в магазина веднага.' : 'Стават чернова и изчезват от магазина. Нищо не се изтрива.'}</p>
            {confirm === 'ACTIVE' && issue !== 'draft' ? <div className="notice is-warn"><AlertIcon />Избраните имат проблем „{summary?.issues[issue].label}“. Сигурни ли сте, че са готови за клиенти?</div> : null}
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setConfirm(null)}>Отказ</Button>
              <Button variant="primary" onClick={() => void changeStatus()}>{confirm === 'ACTIVE' ? 'Публикувай' : 'Скрий'}</Button>
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
