import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { AutomationIcon, InventoryIcon, MissingIcon, PricesIcon, QualityIcon, SignalIcon, SkuIcon, TranslateIcon } from '../components/layout/NavIcons';
import { Pill, type Tone } from '../components/feedback/StatusBadge';
import { AlertIcon, ArrowRightIcon, BoxIcon, CheckIcon, ClockIcon, LayersIcon } from '../components/ui/Icons';
import { getMissingSuppliers } from '../lib/api';
import { ago, fmt, navigate, SUPPLIER_INITIALS } from '../lib/format';
import { useHealth } from '../lib/useHealth';
import type { MissingSupplier, SupplierHealth, SupplierKey } from '../lib/types';

type Attention = { key: string; tone: 'err' | 'warn' | 'ok'; icon: ReactNode; title: string; detail: string; action: string; href: string };

function greeting() {
  const h = new Date().getHours();
  if (h < 11) return 'Добро утро';
  if (h < 18) return 'Добър ден';
  return 'Добър вечер';
}

function syncTone(days: number | null, staleDays: number): Tone {
  if (days == null) return 'err';
  if (days > 30) return 'err';
  if (days > staleDays) return 'warn';
  return 'ok';
}

function syncLabel(days: number | null) {
  if (days == null) return 'няма синхрон';
  if (days === 0) return 'днес';
  if (days === 1) return 'вчера';
  return `преди ${days} дни`;
}

function buildAttention(list: SupplierHealth[], staleDays: number): Attention[] {
  const items: Attention[] = [];
  for (const h of list) {
    if (!h.feed.ok) {
      items.push({ key: `${h.key}-feed`, tone: 'err', icon: <AlertIcon />, title: `${h.name}: фийдът не се зарежда`, detail: 'Проверете адреса на фийда при доставчика или в настройките на Vercel.', action: 'Към наличности', href: '/inventory' });
    }
    const days = h.inventory.daysSinceSync;
    if (days == null || days > staleDays) {
      items.push({
        key: `${h.key}-inv`, tone: days == null || days > 30 ? 'err' : 'warn', icon: <ClockIcon />,
        title: days == null ? `${h.name}: наличностите никога не са синхронизирани` : `${h.name}: наличностите не са обновявани от ${days} дни`,
        detail: 'Клиентите може да виждат грешна наличност. Прегледът отнема около минута.', action: 'Синхронизирай', href: '/inventory',
      });
    }
    if (h.missing.ok && h.missing.missingInStock > 0) {
      items.push({
        key: `${h.key}-missing`, tone: 'warn', icon: <BoxIcon />,
        title: `${h.name}: ${fmt(h.missing.missingInStock)} нови продукта с наличност`,
        detail: `Има ги при доставчика, но не и в магазина · ${fmt(h.missing.categoriesWithMissing)} категории`, action: 'Добави', href: `/missing-products?supplier=${h.key}`,
      });
    }
    if (h.sku.ok && (h.sku.toChange > 0 || h.sku.conflicts > 0)) {
      items.push({
        key: `${h.key}-sku`, tone: h.sku.conflicts ? 'err' : 'warn', icon: <LayersIcon />,
        title: `${h.name}: ${fmt(h.sku.toChange)} продукта със стар SKU`,
        detail: h.sku.conflicts ? `${fmt(h.sku.conflicts)} конфликта за ръчен преглед` : 'Еднократна смяна към новия код от фийда.', action: 'Промени', href: `/sku-migration?supplier=${h.key}`,
      });
    }
  }
  const rank = { err: 0, warn: 1, ok: 2 };
  return items.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

export function HomePage() {
  const { snapshot, refreshing } = useHealth();
  const [suppliers, setSuppliers] = useState<MissingSupplier[]>([]);

  useEffect(() => {
    getMissingSuppliers().then((data) => setSuppliers(data.suppliers)).catch(() => undefined);
  }, []);

  const health = useMemo(() => (snapshot ? Object.values(snapshot.suppliers) : []), [snapshot]);
  const staleDays = snapshot?.staleSyncDays ?? 7;
  const attention = useMemo(() => buildAttention(health, staleDays), [health, staleDays]);
  const totals = useMemo(() => ({
    feed: health.reduce((s, h) => s + (h.feed.ok ? h.feed.productCount : 0), 0),
    missing: health.reduce((s, h) => s + (h.missing.ok ? h.missing.missing : 0), 0),
    missingInStock: health.reduce((s, h) => s + (h.missing.ok ? h.missing.missingInStock : 0), 0),
    oldSku: health.reduce((s, h) => s + (h.sku.ok ? h.sku.toChange : 0), 0),
    oldestSync: health.reduce<number | null>((max, h) => (h.inventory.daysSinceSync == null ? max : Math.max(max ?? 0, h.inventory.daysSinceSync)), null),
  }), [health]);
  const multiplier = (key: SupplierKey) => suppliers.find((s) => s.key === key)?.priceMultiplier;

  const today = new Date().toLocaleDateString('bg-BG', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <DashboardLayout active="home" title="Табло" subtitle="Състояние на каталога, доставчиците и магазина">
      <section className="hero">
        <div>
          <h2>{greeting()}!</h2>
          <p>
            {snapshot
              ? attention.length
                ? `Днес е ${today}. ${attention.length === 1 ? '1 задача изисква' : `${attention.length} задачи изискват`} внимание.`
                : `Днес е ${today}. Всичко е наред — няма чакащи задачи.`
              : `Днес е ${today}. Подготвяме първата проверка на доставчиците…`}
          </p>
          <span className="hero-chip">
            {refreshing ? <span className="spinner" /> : <ClockIcon size={14} />}
            {refreshing ? 'Проверката се обновява (до 1 мин)…' : snapshot ? `Проверено ${ago(snapshot.generatedAt)} · автоматично всяка сутрин` : 'Няма проверка'}
          </span>
        </div>
        <div className="hero-stats">
          <div className="hero-stat"><b>{snapshot ? fmt(totals.feed) : '—'}</b><span>продукта във фийдовете</span></div>
          <div className="hero-stat"><b>{snapshot ? fmt(totals.missingInStock) : '—'}</b><span>нови с наличност</span></div>
          <div className="hero-stat"><b>{snapshot ? syncLabel(totals.oldestSync) : '—'}</b><span>най-стар синхрон</span></div>
          <div className="hero-stat"><b>{snapshot ? fmt(totals.oldSku) : '—'}</b><span>стари SKU</span></div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Изисква внимание</h2>
            <p className="card-sub">Подредено по важност. Всяка задача води директно до нужното действие.</p>
          </div>
          {attention.length ? <Pill tone="warn">{attention.length} задачи</Pill> : snapshot ? <Pill tone="ok" dot>Всичко е наред</Pill> : null}
        </div>
        <div className="card-body">
          {!snapshot ? (
            <div className="attention">
              {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 62 }} />)}
            </div>
          ) : attention.length ? (
            <div className="attention">
              {attention.map((item) => (
                <div key={item.key} className={`attention-item is-${item.tone}`}>
                  <span className="a-ico">{item.icon}</span>
                  <div><b>{item.title}</b><small>{item.detail}</small></div>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate(item.href)}>
                    {item.action}<ArrowRightIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="attention">
              <div className="attention-item is-ok">
                <span className="a-ico"><CheckIcon /></span>
                <div><b>Каталогът е актуален</b><small>Наличностите са синхронизирани, няма нови продукти с наличност и стари SKU.</small></div>
                <span />
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="section-title"><h2>Доставчици</h2><p>Фийдове, наличности и нови продукти по доставчик</p></div>
      <section className="supplier-cards">
        {(health.length ? health : suppliers.map((s) => ({ key: s.key, name: s.name, vendor: s.vendor } as SupplierHealth))).map((h) => {
          const m = multiplier(h.key);
          const days = h.inventory?.daysSinceSync ?? null;
          return (
            <article key={h.key} className="card supplier-card">
              <div>
                <div className="sc-head">
                  <span className={`sc-avatar ${h.key}`}>{SUPPLIER_INITIALS[h.key]}</span>
                  <div>
                    <div className="sc-name">{h.name}</div>
                    <div className="sc-meta">Vendor „{h.vendor}“{m ? ` · надценка ×${m}` : ''}</div>
                  </div>
                </div>
                <dl className="sc-facts">
                  <div><dt>Във фийда</dt><dd>{h.feed?.ok ? fmt(h.feed.productCount) : '—'}</dd></div>
                  <div><dt>Липсват</dt><dd>{h.missing?.ok ? fmt(h.missing.missing) : '—'}</dd></div>
                  <div><dt>Стари SKU</dt><dd>{h.sku?.ok ? fmt(h.sku.toChange) : '—'}</dd></div>
                </dl>
              </div>
              <div>
                <ul className="sc-rows">
                  <li>
                    <span><LayersIcon />Фийд</span>
                    {h.feed ? (h.feed.ok ? <Pill tone={h.feed.source === 'url' ? 'ok' : 'warn'} dot>{h.feed.source === 'url' ? 'Live' : 'Локален файл'} · {ago(h.feed.snapshotAt)}</Pill> : <Pill tone="err" dot>Недостъпен</Pill>) : <Pill>—</Pill>}
                  </li>
                  <li>
                    <span><InventoryIcon />Наличности</span>
                    {h.inventory ? <Pill tone={syncTone(days, staleDays)} dot>{syncLabel(days)}</Pill> : <Pill>—</Pill>}
                  </li>
                  <li>
                    <span><MissingIcon />Нови с наличност</span>
                    {h.missing?.ok ? <Pill tone={h.missing.missingInStock ? 'warn' : 'ok'}>{h.missing.missingInStock ? fmt(h.missing.missingInStock) : 'няма'}</Pill> : <Pill>—</Pill>}
                  </li>
                </ul>
              </div>
              <div className="sc-foot">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate('/inventory')}>Наличности</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(`/missing-products?supplier=${h.key}`)}>Нови продукти</button>
              </div>
            </article>
          );
        })}
      </section>

      <div className="section-title"><h2>Инструменти</h2><p>Всяка операция първо показва преглед и чак след потвърждение записва в Shopify</p></div>
      <section className="module-grid">
        <button type="button" className="module" onClick={() => navigate('/inventory')}>
          <div className="module-top"><span className="module-ico"><InventoryIcon /></span>{totals.oldestSync != null && totals.oldestSync > staleDays ? <Pill tone="warn">{syncLabel(totals.oldestSync)}</Pill> : null}</div>
          <b>Наличности</b>
          <p>Обновете количествата в Shopify от фийдовете на доставчиците с един бутон.</p>
          <span className="module-cta">Синхронизирай →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/missing-products')}>
          <div className="module-top"><span className="module-ico"><MissingIcon /></span>{totals.missingInStock ? <Pill tone="warn">{fmt(totals.missingInStock)} нови</Pill> : null}</div>
          <b>Липсващи продукти</b>
          <p>Намерете продуктите на доставчиците, които ги няма в магазина, и ги качете директно.</p>
          <span className="module-cta">Прегледай →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/prices')}>
          <div className="module-top"><span className="module-ico"><PricesIcon /></span></div>
          <b>Цени и промоции</b>
          <p>Пуснете или спрете промоция и сменете надценката с ясен пример преди запис.</p>
          <span className="module-cta">Управлявай →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/sku-migration')}>
          <div className="module-top"><span className="module-ico"><SkuIcon /></span>{totals.oldSku ? <Pill tone="warn">{fmt(totals.oldSku)} стари</Pill> : <Pill tone="ok">готово</Pill>}</div>
          <b>Промяна на SKU</b>
          <p>Еднократна смяна на старите кодове към новия идентификатор от фийда.</p>
          <span className="module-cta">Отвори →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/automation')}>
          <div className="module-top"><span className="module-ico"><AutomationIcon /></span></div>
          <b>Автоматизация</b>
          <p>Всяка сутрин синхрон на наличностите и отчет по имейл до екипа.</p>
          <span className="module-cta">Настрой →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/price-signals')}>
          <div className="module-top"><span className="module-ico"><SignalIcon /></span></div>
          <b>Ценови сигнали</b>
          <p>Продукти под доставна цена, нисък марж и цени за поскъпване.</p>
          <span className="module-cta">Виж сигналите →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/quality')}>
          <div className="module-top"><span className="module-ico"><QualityIcon /></span></div>
          <b>Качество на каталога</b>
          <p>Без снимка, без описание, непреведени — и масово публикуване.</p>
          <span className="module-cta">Провери →</span>
        </button>
        <button type="button" className="module" onClick={() => navigate('/translations')}>
          <div className="module-top"><span className="module-ico"><TranslateIcon /></span></div>
          <b>Преводи с AI</b>
          <p>Английски и гръцки заглавия и описания на български за минути.</p>
          <span className="module-cta">Преведи →</span>
        </button>
      </section>
    </DashboardLayout>
  );
}
