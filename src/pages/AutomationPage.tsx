import { useEffect, useMemo, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Button } from '../components/ui/Buttons';
import { Switch } from '../components/ui/Switch';
import { Progress } from '../components/feedback/Progress';
import { Pill } from '../components/feedback/StatusBadge';
import { AlertIcon, CheckIcon, ClockIcon, InfoIcon, RefreshIcon, XIcon } from '../components/ui/Icons';
import { getAutomation, getEmailPreview, runAutomationStep, saveAutomation, sendTestEmail, startAutomation } from '../lib/api';
import { ago, fmt, shortDate, SUPPLIER_NAMES } from '../lib/format';
import type { AutomationRun, AutomationSettings, AutomationState, AutomationStepResult, Recipient, SupplierKey } from '../lib/types';

const SUPPLIERS: SupplierKey[] = ['megapap', 'b2bmarkt', 'symetron'];
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;

function stepLabel(step: string) {
  if (step.startsWith('inventory:')) return `Наличности · ${SUPPLIER_NAMES[step.split(':')[1]]}`;
  return ({ health: 'Проверка на доставчиците', insights: 'Цени и качество', email: 'Отчет по имейл' } as Record<string, string>)[step] || step;
}

function stepSummary(step: string, r?: AutomationStepResult) {
  if (!r) return '';
  if (r.status === 'failed') return r.reason || 'грешка';
  if (step.startsWith('inventory:')) {
    if (r.status === 'preview') return `${fmt(r.changes)} промени чакат (само проверка)`;
    if (r.status === 'held') return `задържан: ${fmt(r.changes)} промени (${r.changePercent}%) над прага`;
    if (r.status === 'blocked') return `спрян: ${r.reason}`;
    return `${fmt(r.updated)} обновени${r.errors ? ` · ${r.errors} грешки` : ''}${r.status === 'partial' ? ' · частично (времето изтече)' : ''}`;
  }
  if (step === 'health') return `${fmt(r.suppliers?.reduce((s, x) => s + (x.missingInStock || 0), 0))} нови продукта с наличност`;
  if (step === 'insights') return [r.quality ? `качество ${r.quality.score}/100` : '', r.prices?.length ? `${fmt(r.prices.reduce((s, p) => s + (p.underpriced || 0), 0))} цени за поскъпване` : ''].filter(Boolean).join(' · ');
  if (step === 'email') return r.emailed?.length ? `изпратен до ${r.emailed.length}${r.problems?.length ? ` · ${r.problems.length} проблема` : ''}` : r.reason || 'не е изпратен';
  return '';
}

function tone(r?: AutomationStepResult) {
  if (!r) return '';
  if (r.status === 'failed' || r.status === 'blocked') return 'err';
  if (r.status === 'held' || r.status === 'partial' || r.errors) return 'warn';
  return 'ok';
}

export function AutomationPage() {
  const [state, setState] = useState<AutomationState | null>(null);
  const [draft, setDraft] = useState<AutomationSettings | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [run, setRun] = useState<AutomationRun | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [testing, setTesting] = useState(false);
  const [preview, setPreview] = useState<{ subject: string | null; html: string | null } | null>(null);
  const [confirmRun, setConfirmRun] = useState(false);

  async function load() {
    try {
      const s = await getAutomation();
      setState(s);
      setDraft(s.settings);
      setRun(s.run);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Настройките не се заредиха.');
    }
  }
  useEffect(() => { void load(); }, []);

  const dirty = useMemo(() => !!state && !!draft && JSON.stringify({ ...state.settings, updatedAt: '' }) !== JSON.stringify({ ...draft, updatedAt: '' }), [state, draft]);
  const update = (patch: Partial<AutomationSettings>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const { settings } = await saveAutomation(draft);
      setState((s) => (s ? { ...s, settings } : s));
      setDraft(settings);
      setNotice('Настройките са запазени.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не успях да запазя.');
    } finally {
      setSaving(false);
    }
  }

  function addRecipient() {
    const email = newEmail.trim().toLowerCase();
    if (!draft || !EMAIL_RE.test(email)) { setError('Въведете валиден имейл адрес.'); return; }
    if (draft.recipients.some((r) => r.email === email)) { setError('Този имейл вече е добавен.'); return; }
    setError('');
    update({ recipients: [...draft.recipients, { email, name: newName.trim(), daily: true, problems: true }] });
    setNewEmail(''); setNewName('');
  }
  const setRecipient = (email: string, patch: Partial<Recipient>) => draft && update({ recipients: draft.recipients.map((r) => (r.email === email ? { ...r, ...patch } : r)) });

  async function onTest() {
    if (!draft?.recipients.length) return;
    setTesting(true); setError(''); setNotice('');
    try {
      const r = await sendTestEmail(draft.recipients.map((x) => x.email));
      setNotice(`Тестовият имейл е изпратен до ${r.accepted} получател(я) през ${state?.mail.label}. Проверете и папка „Спам“.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Имейлът не бе изпратен.');
    } finally {
      setTesting(false);
    }
  }

  async function runNow() {
    setConfirmRun(false); setError(''); setNotice('');
    try {
      if (dirty) await save();
      let { run: current } = await startAutomation();
      setRun(current);
      for (const step of current.steps) {
        setRunning(step);
        const r = await runAutomationStep(current.id, step);
        current = r.run;
        setRun(current);
      }
      setNotice('Пускането приключи.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Пускането спря.');
    } finally {
      setRunning(null);
      void load();
    }
  }

  async function openPreview() {
    try { setPreview(await getEmailPreview()); } catch (err) { setError(err instanceof Error ? err.message : 'Прегледът не се зареди.'); }
  }

  const mail = state?.mail;
  const ready = [
    { ok: !!state?.cronReady, title: 'Дневно пускане', text: state?.cronReady ? state.schedule : 'Добавете CRON_SECRET във Vercel → Settings → Environment Variables' },
    { ok: !!mail?.configured, title: 'Имейл', text: mail?.configured ? `${mail.label} · от ${mail.from}` : 'Свържете Gmail или Resend — вижте стъпките вдясно' },
    { ok: !!draft?.recipients.length, title: 'Получатели', text: draft?.recipients.length ? `${draft.recipients.length} души получават отчета` : 'Добавете поне един имейл по-долу' },
  ];
  const done = run ? run.done.length : 0;

  return (
    <DashboardLayout
      active="automation"
      title="Автоматизация"
      subtitle="Ежедневен синхрон на наличностите и отчет по имейл — без да натискате бутони"
      actions={
        <>
          {draft ? <Pill tone={draft.enabled ? 'ok' : 'neutral'} dot>{draft.enabled ? 'Включена' : 'Изключена'}</Pill> : null}
          <Button variant="secondary" icon={<RefreshIcon />} disabled={!draft || !!running} onClick={() => setConfirmRun(true)}>Пусни сега</Button>
        </>
      }
    >
      {error ? <div className="notice is-error"><AlertIcon />{error}</div> : null}
      {notice ? <div className="notice is-ok"><CheckIcon />{notice}</div> : null}
      {!draft ? <div className="card card-pad"><Progress text="Зареждат се настройките…" /></div> : (
        <div className="two-col">
          <div className="stack" style={{ gap: 16 }}>
            <section className="card">
              <div className="card-head">
                <div><h2>Всяка сутрин автоматично</h2><p className="card-sub">{state?.schedule}. Работи и когато никой не е отворил таблото.</p></div>
                <Switch large checked={draft.enabled} label="Включи автоматизацията" onChange={(v) => update({ enabled: v })} />
              </div>
              <div className="card-body stack">
                <div className="grid grid-2" style={{ gap: 10 }}>
                  <button type="button" className={`radio-card${draft.mode === 'apply' ? ' active' : ''}`} onClick={() => update({ mode: 'apply' })}>
                    <span className="radio-dot" /><span><b>Синхронизирай</b><small>Обновява наличностите в Shopify и праща отчет.</small></span>
                  </button>
                  <button type="button" className={`radio-card${draft.mode === 'preview' ? ' active' : ''}`} onClick={() => update({ mode: 'preview' })}>
                    <span className="radio-dot" /><span><b>Само проверка</b><small>Нищо не записва — само отчет какво би се променило. Добро за първата седмица.</small></span>
                  </button>
                </div>
                {!draft.enabled ? <div className="notice is-info"><InfoIcon />Докато е изключена, всяка сутрин се обновява само проверката на таблото.</div> : null}
              </div>
            </section>

            <section className="card">
              <div className="card-head is-flat"><div><h2>Какво се прави</h2><p className="card-sub">Същите защити като при ръчния синхрон.</p></div></div>
              <div className="card-body" style={{ paddingTop: 0 }}>
                {SUPPLIERS.map((key) => (
                  <div key={key} className="setting-row">
                    <div><b>Наличности · {SUPPLIER_NAMES[key]}</b><small>Сравнява фийда с Shopify и обновява количествата</small></div>
                    <Switch checked={draft.inventory.suppliers[key]} label={`Наличности ${SUPPLIER_NAMES[key]}`} onChange={(v) => update({ inventory: { ...draft.inventory, suppliers: { ...draft.inventory.suppliers, [key]: v } } })} />
                  </div>
                ))}
                <div className="setting-row">
                  <div><b>Праг за безопасност</b><small>Ако се променят повече от {draft.inventory.maxChangePct}% от продуктите, синхронът спира и пишем на вас</small></div>
                  <div className="input-affix" style={{ width: 120 }}><input inputMode="numeric" value={draft.inventory.maxChangePct} aria-label="Праг в проценти" onChange={(e) => update({ inventory: { ...draft.inventory, maxChangePct: Number(e.target.value.replace(/\D/g, '')) || 0 } })} style={{ fontSize: 15 }} /><span>%</span></div>
                </div>
                <div className="setting-row">
                  <div><b>Ценови сигнали в отчета</b><small>Продукти под доставна цена или под ×{draft.minMultiplier} и цени за поскъпване</small></div>
                  <Switch checked={draft.reports.priceSignals} label="Ценови сигнали" onChange={(v) => update({ reports: { ...draft.reports, priceSignals: v } })} />
                </div>
                <div className="setting-row">
                  <div><b>Качество на каталога в отчета</b><small>Оценка, продукти без снимка или описание, непреведени</small></div>
                  <Switch checked={draft.reports.quality} label="Качество" onChange={(v) => update({ reports: { ...draft.reports, quality: v } })} />
                </div>
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div><h2>Получатели на отчета</h2><p className="card-sub">Всеки избира: всеки ден или само когато има проблем.</p></div>
                <Button size="sm" variant="secondary" disabled={!draft.recipients.length || !mail?.configured || testing || dirty} title={dirty ? 'Първо запазете' : undefined} onClick={() => void onTest()}>{testing ? 'Изпраща се…' : 'Изпрати тестов имейл'}</Button>
              </div>
              <div className="card-body" style={{ paddingTop: 6 }}>
                {draft.recipients.length ? draft.recipients.map((r) => (
                  <div key={r.email} className="recipient">
                    <span className="avatar">{(r.name || r.email).slice(0, 2)}</span>
                    <div style={{ minWidth: 0 }}><b>{r.name || r.email}</b>{r.name ? <small>{r.email}</small> : null}</div>
                    <div className="chips">
                      <button type="button" className={`chip${r.daily ? ' active' : ''}`} onClick={() => setRecipient(r.email, { daily: !r.daily, problems: r.daily ? true : r.problems })}>Всеки ден</button>
                      <button type="button" className={`chip${!r.daily && r.problems ? ' active' : ''}`} onClick={() => setRecipient(r.email, { daily: false, problems: true })}>Само при проблем</button>
                    </div>
                    <button type="button" className="icon-btn" aria-label={`Премахни ${r.email}`} onClick={() => update({ recipients: draft.recipients.filter((x) => x.email !== r.email) })}><XIcon size={15} /></button>
                  </div>
                )) : <p className="muted" style={{ padding: '8px 0' }}>Още няма получатели.</p>}
                <form className="add-row" onSubmit={(e) => { e.preventDefault(); addRecipient(); }}>
                  <input className="input" id="new-email" type="email" placeholder="имейл@mebelcenter.bg" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} aria-label="Имейл" />
                  <input className="input" id="new-name" placeholder="Име (по желание)" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="Име" />
                  <Button type="submit" variant="secondary">Добави</Button>
                </form>
              </div>
            </section>
          </div>

          <div className="sticky-col">
            <section className="card">
              <div className="card-head is-flat"><div><h2>Готовност</h2></div></div>
              <div className="card-body" style={{ paddingTop: 6 }}>
                <ul className="ready-list">
                  {ready.map((r) => (
                    <li key={r.title}><span className={`r-ico ${r.ok ? 'ok' : 'no'}`}>{r.ok ? '✓' : '!'}</span><span><b>{r.title}</b><small>{r.text}</small></span><span /></li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div><h2>Последно пускане</h2><p className="card-sub">{run ? `${run.trigger === 'cron' ? 'Автоматично' : 'Ръчно'} · ${shortDate(run.startedAt)} · ${run.mode === 'preview' ? 'само проверка' : 'синхрон'}` : 'Още не е пускана'}</p></div>
                {run?.results.email ? <Button size="sm" variant="ghost" onClick={() => void openPreview()}>Виж имейла</Button> : null}
              </div>
              <div className="card-body" style={{ paddingTop: 6 }}>
                {run ? (
                  <>
                    {running ? <div style={{ marginBottom: 10 }}><Progress percent={Math.round((done / run.steps.length) * 100)} text={`${stepLabel(running)}…`} /></div> : null}
                    <ul className="step-list">
                      {run.steps.map((step, i) => {
                        const r = run.results[step];
                        const isRunning = running === step;
                        return (
                          <li key={step}>
                            <span className={`step-dot ${isRunning ? 'run' : tone(r)}`}>{isRunning ? <span className="spinner" style={{ width: 10, height: 10 }} /> : r ? (tone(r) === 'ok' ? '✓' : '!') : i + 1}</span>
                            <span><b>{stepLabel(step)}</b><small>{isRunning ? 'работи…' : r ? stepSummary(step, r) : 'чака'}</small></span>
                            <span />
                          </li>
                        );
                      })}
                    </ul>
                    {run.finishedAt ? <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>Приключи {ago(run.finishedAt)}</p> : !running ? <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>Работи на сървъра…</p> : null}
                  </>
                ) : <div className="empty-state" style={{ padding: 24 }}><span className="empty-ico"><ClockIcon /></span><p>Натиснете „Пусни сега“, за да видите какво прави автоматизацията.</p></div>}
              </div>
            </section>

            {!mail?.configured ? (
              <section className="card howto">
                <div className="card-head is-flat"><div><h2>Свържете имейл</h2><p className="card-sub">Еднократно, във Vercel → Settings → Environment Variables. После Redeploy.</p></div></div>
                <div className="card-body stack" style={{ paddingTop: 6 }}>
                  <div>
                    <b className="strong">Вариант 1 · Gmail / Google Workspace</b>
                    <ol>
                      <li>В Google акаунта включете двустепенна защита.</li>
                      <li>Отворете myaccount.google.com/apppasswords и създайте парола за приложение „Mebelcenter“.</li>
                      <li>Добавете във Vercel:</li>
                    </ol>
                    <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                      <div className="code-line">SMTP_HOST=smtp.gmail.com</div>
                      <div className="code-line">SMTP_USER=вашият@gmail.com</div>
                      <div className="code-line">SMTP_PASS=паролата-за-приложение</div>
                    </div>
                  </div>
                  <div className="divider" />
                  <div>
                    <b className="strong">Вариант 2 · Resend (от вашия домейн)</b>
                    <ol>
                      <li>Регистрация в resend.com и потвърждение на домейна mebelcenter.bg.</li>
                      <li>Добавете RESEND_API_KEY и MAIL_FROM, напр. „Mebelcenter &lt;ops@mebelcenter.bg&gt;“.</li>
                    </ol>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        </div>
      )}

      {dirty ? (
        <div className="actionbar">
          <div><b>Незапазени промени</b><small>Ще важат от следващото пускане</small></div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => state && setDraft(state.settings)}>Отказ</Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Запазва се…' : 'Запази'}</Button>
          </div>
        </div>
      ) : null}

      {confirmRun && draft ? (
        <div className="modal-overlay" onMouseDown={() => setConfirmRun(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="run-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><RefreshIcon /></div>
            <h3 id="run-title">Пускане сега</h3>
            <p className="modal-sub">{draft.mode === 'apply' ? 'Ще синхронизира наличностите на избраните доставчици в Shopify и ще изпрати отчета.' : 'Само проверка: нищо не се записва, отчетът показва какво би се променило.'} Отнема няколко минути — не затваряйте страницата.</p>
            <ul className="check-list">
              {SUPPLIERS.map((k) => <li key={k} className={draft.inventory.suppliers[k] ? '' : 'no'}>Наличности · {SUPPLIER_NAMES[k]}</li>)}
              <li>Проверка на доставчиците</li>
              <li className={draft.reports.priceSignals || draft.reports.quality ? '' : 'no'}>Цени и качество</li>
              <li className={draft.recipients.length && mail?.configured ? '' : 'no'}>Имейл до {draft.recipients.length} получатели</li>
            </ul>
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setConfirmRun(false)}>Отказ</Button>
              <Button variant="primary" onClick={() => void runNow()}>{dirty ? 'Запази и пусни' : 'Пусни'}</Button>
            </div>
          </div>
        </div>
      ) : null}

      {preview ? (
        <div className="modal-overlay" onMouseDown={() => setPreview(null)}>
          <div className="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="preview-title" onMouseDown={(e) => e.stopPropagation()}>
            <h3 id="preview-title">{preview.subject || 'Няма отчет'}</h3>
            <p className="modal-sub">Така изглежда последният изпратен отчет.</p>
            {preview.html ? <iframe className="email-frame" title="Преглед на имейла" sandbox="" srcDoc={preview.html} /> : null}
            <div className="modal-actions"><Button variant="primary" onClick={() => setPreview(null)}>Затвори</Button></div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}
