/**
 * Automation: a daily run (Vercel Cron) or a manual run ("Пусни сега").
 *
 * A run is a list of steps. Each step is its own HTTP call, so no single
 * serverless invocation hits the time limit:
 *   inventory:<supplier>  preview → (apply) the stock sync with the same safety
 *                         guards as the manual page (feed health, % threshold)
 *   health                refresh the dashboard health snapshot
 *   insights              price signals per supplier + catalog quality
 *   email                 send the summary to the recipients, write the journal
 * Cron runs chain the steps server-side; manual runs are driven by the browser.
 */

import crypto from 'node:crypto';
import { createOpsStore } from './ops/store.js';
import { createJournal } from './journal.js';
import { createInventoryService } from './inventory/service.js';
import { refreshHealth } from './health.js';
import { computePriceSignals } from './price-signals.js';
import { qualitySummary } from './quality.js';
import { EMAIL_RE, mailStatus, sendMail } from './notify/mailer.js';

export const SUPPLIER_KEYS = ['megapap', 'b2bmarkt', 'symetron'];
const NAMES = { megapap: 'MegaPap', b2bmarkt: 'B2BMarkt', symetron: 'Symetron' };
const SETTINGS_KEY = 'automation_settings';
const RUN_KEY = 'automation_run';
const STEP_BUDGET_MS = 250_000;
const STALE_RUN_MS = 45 * 60 * 1000;

export const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  enabled: false,
  mode: 'apply',
  inventory: { suppliers: { megapap: true, b2bmarkt: true, symetron: true }, maxChangePct: 40 },
  reports: { priceSignals: true, quality: true },
  minMultiplier: 1.3,
  recipients: [],
});

/** Pure: merge + validate settings coming from the page. Exported for tests. */
export function normalizeSettings(input = {}, previous = DEFAULT_SETTINGS) {
  const base = { ...DEFAULT_SETTINGS, ...previous };
  const recipients = Array.isArray(input.recipients ?? base.recipients) ? (input.recipients ?? base.recipients) : [];
  const seen = new Set();
  const cleanRecipients = [];
  for (const r of recipients.slice(0, 20)) {
    const email = String(r?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw Object.assign(new Error(`Невалиден имейл: ${r?.email || '(празен)'}`), { statusCode: 400 });
    if (seen.has(email)) continue;
    seen.add(email);
    cleanRecipients.push({ email, name: String(r?.name || '').trim().slice(0, 60), daily: r?.daily !== false, problems: r?.problems !== false });
  }
  const pct = Number(input.inventory?.maxChangePct ?? base.inventory.maxChangePct);
  const min = Number(input.minMultiplier ?? base.minMultiplier);
  const suppliersIn = input.inventory?.suppliers ?? base.inventory.suppliers;
  return {
    version: 1,
    enabled: Boolean(input.enabled ?? base.enabled),
    mode: (input.mode ?? base.mode) === 'preview' ? 'preview' : 'apply',
    inventory: {
      suppliers: Object.fromEntries(SUPPLIER_KEYS.map((k) => [k, Boolean(suppliersIn?.[k])])),
      maxChangePct: Number.isFinite(pct) ? Math.min(100, Math.max(5, Math.round(pct))) : 40,
    },
    reports: { priceSignals: Boolean(input.reports?.priceSignals ?? base.reports.priceSignals), quality: Boolean(input.reports?.quality ?? base.reports.quality) },
    minMultiplier: Number.isFinite(min) && min > 0 && min < 10 ? Math.round(min * 100) / 100 : 1.3,
    recipients: cleanRecipients,
    updatedAt: new Date().toISOString(),
  };
}

/** Pure: which steps a run has. */
export function planSteps(settings, { healthOnly = false } = {}) {
  if (healthOnly) return ['health'];
  return [
    ...SUPPLIER_KEYS.filter((k) => settings.inventory.suppliers[k]).map((k) => `inventory:${k}`),
    'health',
    ...(settings.reports.priceSignals || settings.reports.quality ? ['insights'] : []),
    'email',
  ];
}

/** Pure: problems worth an alert, from a finished (or partial) run. */
export function runProblems(run) {
  const out = [];
  for (const [step, r] of Object.entries(run.results || {})) {
    if (step.startsWith('inventory:')) {
      const name = NAMES[step.split(':')[1]];
      if (r.status === 'blocked') out.push(`${name}: синхронът е спрян — ${r.reason}`);
      else if (r.status === 'held') out.push(`${name}: ${r.changes} промени (${r.changePercent}%) надвишават прага — нужно е ръчно одобрение`);
      else if (r.status === 'failed') out.push(`${name}: грешка — ${r.reason}`);
      else if (r.errors) out.push(`${name}: ${r.errors} грешки при запис`);
    } else if (r?.status === 'failed') out.push(`Стъпка „${step}“: ${r.reason}`);
  }
  for (const s of run.results?.insights?.prices || []) if (s.loss) out.push(`${NAMES[s.supplier]}: ${s.loss} продукта се продават под доставна цена`);
  for (const s of run.results?.health?.suppliers || []) if (!s.feedOk) out.push(`${NAMES[s.key]}: фийдът не се зарежда`);
  return out;
}

export function createAutomation({ store = createOpsStore(), journal = createJournal({ store }), now = () => Date.now() } = {}) {
  async function getSettings() {
    const saved = await store.get(SETTINGS_KEY);
    return saved ? normalizeSettings(saved, DEFAULT_SETTINGS) : { ...DEFAULT_SETTINGS, inventory: { ...DEFAULT_SETTINGS.inventory, suppliers: { ...DEFAULT_SETTINGS.inventory.suppliers } }, reports: { ...DEFAULT_SETTINGS.reports }, recipients: [] };
  }

  async function saveSettings(input) {
    const previous = await getSettings();
    const next = normalizeSettings(input, previous);
    await store.set(SETTINGS_KEY, next);
    const changes = [];
    if (previous.enabled !== next.enabled) changes.push(next.enabled ? 'включена' : 'изключена');
    if (previous.mode !== next.mode) changes.push(next.mode === 'apply' ? 'режим: синхронизира' : 'режим: само проверка');
    if (previous.recipients.length !== next.recipients.length) changes.push(`${next.recipients.length} получатели`);
    await journal.add({ type: 'settings', title: 'Настройките на автоматизацията са променени', detail: changes.join(' · '), link: '/automation' }).catch(() => undefined);
    return next;
  }

  const getRun = () => store.get(RUN_KEY);

  async function startRun({ trigger = 'manual', appUrl = null, healthOnly = false } = {}) {
    const current = await getRun();
    if (current && !current.finishedAt && now() - new Date(current.startedAt).getTime() < STALE_RUN_MS) {
      throw Object.assign(new Error('Автоматизацията вече работи. Изчакайте да приключи.'), { statusCode: 409 });
    }
    const settings = await getSettings();
    const steps = planSteps(settings, { healthOnly });
    const run = { id: crypto.randomUUID(), trigger, mode: settings.mode, appUrl, startedAt: new Date(now()).toISOString(), finishedAt: null, steps, done: [], results: {} };
    await store.set(RUN_KEY, run);
    return run;
  }

  async function saveStep(run, step, result) {
    const latest = (await getRun()) || run;
    if (latest.id !== run.id) throw Object.assign(new Error('Стартирано е ново пускане.'), { statusCode: 409 });
    latest.results[step] = result;
    latest.done = Array.from(new Set([...(latest.done || []), step]));
    if (latest.done.length >= latest.steps.length) latest.finishedAt = new Date(now()).toISOString();
    await store.set(RUN_KEY, latest);
    return latest;
  }

  async function inventoryStep(supplier, settings) {
    const started = now();
    const service = createInventoryService();
    const p = await service.preview({ supplier, allowPartial: true });
    const base = { changes: p.summary.changes, alreadyCorrect: p.summary.alreadyCorrect, skippedRows: p.summary.skipped, changePercent: p.changePercent };
    if (p.feedHealth?.blocked || p.prerequisites.length) return { status: 'blocked', reason: p.prerequisites[0] || 'фийдът изглежда непълен', ...base };
    if (!p.summary.changes) return { status: 'ok', updated: 0, ...base };
    if (p.changePercent > settings.inventory.maxChangePct) return { status: 'held', ...base };
    if (settings.mode === 'preview') return { status: 'preview', ...base };
    if (!p.canApply) return { status: 'blocked', reason: 'няма разрешение за запис', ...base };
    const totals = { updated: 0, skipped: 0, errors: 0 };
    let done = 0;
    for (const token of p.batches) {
      if (now() - started > STEP_BUDGET_MS) break;
      const r = await service.applyBatch({ supplier, token, confirm: true, allowLargeApply: p.thresholdExceeded });
      for (const k of Object.keys(totals)) totals[k] += r.counts[k];
      done++;
    }
    return { status: done < p.batches.length ? 'partial' : 'ok', ...totals, ...base, batches: p.batches.length, batchesDone: done };
  }

  async function healthStep() {
    const snap = await refreshHealth();
    return {
      status: 'ok',
      generatedAt: snap.generatedAt,
      suppliers: Object.values(snap.suppliers).map((s) => ({
        key: s.key, feedOk: s.feed.ok, products: s.feed.ok ? s.feed.productCount : 0,
        missingInStock: s.missing.ok ? s.missing.missingInStock : null, oldSku: s.sku.ok ? s.sku.toChange : null,
        daysSinceSync: s.inventory.daysSinceSync,
      })),
    };
  }

  async function insightsStep(settings) {
    const out = { status: 'ok', prices: [], quality: null };
    if (settings.reports.priceSignals) {
      for (const supplier of SUPPLIER_KEYS) {
        try {
          const s = await computePriceSignals({ supplierKey: supplier, minMultiplier: settings.minMultiplier });
          out.prices.push({ supplier, matched: s.matched, avgMargin: Math.round(s.avgMargin * 1000) / 10, ...s.counts });
        } catch (error) {
          out.prices.push({ supplier, error: error.message });
        }
      }
    }
    if (settings.reports.quality) {
      const q = await qualitySummary({ fresh: true });
      out.quality = { score: q.score, active: q.active, drafts: q.drafts, noImage: q.activeCounts['no-image'], noDescription: q.activeCounts['no-description'], untranslated: q.counts.untranslated };
    }
    return out;
  }

  async function emailStep(run, settings) {
    const problems = runProblems(run);
    const status = mailStatus();
    const summary = describeRun(run);
    const recipients = settings.recipients.filter((r) => r.daily || (r.problems && problems.length)).map((r) => r.email);
    let sent = null;
    let reason = null;
    if (!status.configured) reason = 'имейлът не е настроен';
    else if (!recipients.length) reason = 'няма получатели за този отчет';
    else {
      const { subject, html, text } = buildEmail(run, problems);
      sent = await sendMail({ to: recipients, subject, html, text });
    }
    await journal.add({
      type: 'automation', source: 'automation', link: '/automation',
      title: run.mode === 'preview' ? 'Автоматична проверка (без запис)' : 'Автоматичен синхрон',
      detail: [summary, problems.length ? `${problems.length} проблема` : 'без проблеми', sent ? `имейл до ${recipients.length}` : reason].filter(Boolean).join(' · '),
      counts: { ok: totalUpdated(run), skipped: 0, failed: problems.length },
    }).catch(() => undefined);
    return { status: 'ok', problems, emailed: sent ? recipients : [], reason };
  }

  async function runStep(runId, step) {
    const run = await getRun();
    if (!run || run.id !== runId) throw Object.assign(new Error('Пускането не е намерено.'), { statusCode: 404 });
    if (!run.steps.includes(step)) throw Object.assign(new Error('Непозната стъпка.'), { statusCode: 400 });
    if (run.done?.includes(step)) return { run, result: run.results[step], skipped: true };
    const settings = await getSettings();
    let result;
    try {
      if (step.startsWith('inventory:')) result = await inventoryStep(step.split(':')[1], settings);
      else if (step === 'health') result = await healthStep();
      else if (step === 'insights') result = await insightsStep(settings);
      else if (step === 'email') result = await emailStep(run, settings);
    } catch (error) {
      result = { status: 'failed', reason: error.message };
    }
    const saved = await saveStep(run, step, result);
    return { run: saved, result };
  }

  return { getSettings, saveSettings, getRun, startRun, runStep };
}

function totalUpdated(run) {
  return Object.entries(run.results || {}).filter(([k]) => k.startsWith('inventory:')).reduce((s, [, r]) => s + (r.updated || 0), 0);
}

function describeRun(run) {
  const parts = [];
  for (const [k, r] of Object.entries(run.results || {})) {
    if (!k.startsWith('inventory:')) continue;
    const name = NAMES[k.split(':')[1]];
    if (r.status === 'preview') parts.push(`${name}: ${r.changes} чакат`);
    else if (r.status === 'ok' || r.status === 'partial') parts.push(`${name}: ${r.updated || 0} обновени`);
    else parts.push(`${name}: ${r.status === 'held' ? 'задържан' : 'спрян'}`);
  }
  return parts.join(' · ');
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nf = new Intl.NumberFormat('bg-BG');

/** Pure: the summary email. Exported for the preview route and tests. */
export function buildEmail(run, problems = runProblems(run)) {
  const date = new Date(run.startedAt).toLocaleDateString('bg-BG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Sofia' });
  const updated = totalUpdated(run);
  const subject = problems.length
    ? `Mebelcenter · Внимание: ${problems.length} ${problems.length === 1 ? 'проблем' : 'проблема'} · ${date}`
    : `Mebelcenter · Дневен отчет · ${run.mode === 'preview' ? 'проверка' : `${nf.format(updated)} наличности обновени`} · ${date}`;
  const row = (label, value, tone = '#15161a') => `<tr><td style="padding:8px 0;color:#6b6e76;border-bottom:1px solid #eeeeea">${esc(label)}</td><td style="padding:8px 0;text-align:right;font-weight:600;color:${tone};border-bottom:1px solid #eeeeea">${value}</td></tr>`;
  const inventoryRows = Object.entries(run.results || {}).filter(([k]) => k.startsWith('inventory:')).map(([k, r]) => {
    const name = NAMES[k.split(':')[1]];
    const text = r.status === 'preview' ? `${nf.format(r.changes)} чакат (само проверка)`
      : r.status === 'held' ? `задържан · ${nf.format(r.changes)} промени (${r.changePercent}%)`
        : r.status === 'blocked' ? `спрян · ${esc(r.reason)}`
          : r.status === 'failed' ? `грешка · ${esc(r.reason)}`
            : `${nf.format(r.updated || 0)} обновени${r.errors ? ` · ${r.errors} грешки` : ''}`;
    const tone = ['held', 'blocked', 'failed'].includes(r.status) || r.errors ? '#a52a16' : '#17663d';
    return row(name, text, tone);
  }).join('');
  const health = run.results?.health?.suppliers || [];
  const prices = run.results?.insights?.prices || [];
  const quality = run.results?.insights?.quality;
  const link = run.appUrl ? `<p style="margin:24px 0 0"><a href="${esc(run.appUrl)}/dashboard" style="display:inline-block;background:#d23a22;color:#fff;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:600">Отвори таблото</a></p>` : '';
  const section = (title, body) => body ? `<h3 style="margin:24px 0 6px;font-size:15px;color:#15161a">${title}</h3><table style="width:100%;border-collapse:collapse;font-size:14px">${body}</table>` : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f6f6f4;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<div style="background:#1b1c21;color:#fff;border-radius:16px;padding:22px">
<div style="font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.06em">Mebelcenter Операции</div>
<div style="font-size:20px;font-weight:700;margin-top:6px">${problems.length ? 'Има неща за проверка' : 'Всичко мина добре'}</div>
<div style="font-size:14px;opacity:.75;margin-top:4px">${esc(date)} · ${run.mode === 'preview' ? 'режим само проверка' : 'автоматичен синхрон'}</div>
</div>
<div style="background:#fff;border:1px solid #e6e6e2;border-radius:16px;padding:6px 22px 22px;margin-top:12px">
${problems.length ? `<h3 style="margin:18px 0 6px;font-size:15px;color:#a52a16">Внимание</h3><ul style="margin:0;padding-left:18px;color:#a52a16;font-size:14px;line-height:1.6">${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
${section('Наличности', inventoryRows)}
${section('Нови продукти с наличност', health.map((h) => row(NAMES[h.key], h.missingInStock == null ? '—' : nf.format(h.missingInStock))).join(''))}
${section('Цени', prices.filter((p) => !p.error).map((p) => row(NAMES[p.supplier], `марж ${p.avgMargin}% · ${p.underpriced} за поскъпване · ${p.loss + p.low} с нисък марж`, p.loss ? '#a52a16' : '#15161a')).join(''))}
${quality ? section('Качество на каталога', row('Оценка', `${quality.score}/100`) + row('Активни без снимка', nf.format(quality.noImage)) + row('Активни без описание', nf.format(quality.noDescription)) + row('Непреведени', nf.format(quality.untranslated)) + row('Чернови', nf.format(quality.drafts))) : ''}
${link}
</div>
<p style="color:#9a9da4;font-size:12px;text-align:center;margin-top:16px">Получавате този имейл, защото сте добавени в Автоматизация.</p>
</div></body></html>`;
  const text = [subject, '', ...problems.map((p) => `! ${p}`), describeRun(run)].join('\n');
  return { subject, html, text };
}
