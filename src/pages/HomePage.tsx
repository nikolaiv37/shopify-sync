import { useEffect, useState } from 'react';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { InventoryIcon, MissingIcon, PricesIcon, SkuIcon } from '../components/layout/NavIcons';
import { getHealth, getMissingSuppliers, refreshHealth } from '../lib/api';
import type { HealthSnapshot, MissingSupplier, SupplierHealth } from '../lib/types';

const nf = new Intl.NumberFormat('bg-BG');
type Tone = 'ok' | 'warn' | 'err' | 'neutral';
type Cell = { tone: Tone; text: string; href?: string; title?: string };

function ago(iso?: string | null) {
  if (!iso) return '—';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'току-що';
  if (minutes < 60) return `преди ${minutes} мин`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `преди ${hours} ч`;
  return `преди ${Math.round(hours / 24)} дни`;
}

function healthCells(h: SupplierHealth, staleDays: number): Cell[] {
  const feed: Cell = h.feed.ok
    ? { tone: h.feed.source === 'url' ? 'ok' : 'warn', text: `${h.feed.source === 'url' ? 'live' : 'локален'} · ${nf.format(h.feed.productCount)}`, title: `Зареден ${ago(h.feed.snapshotAt)}` }
    : { tone: 'err', text: 'недостъпен', title: h.feed.error };
  const days = h.inventory.daysSinceSync;
  const inventory: Cell = days == null
    ? { tone: 'err', text: 'няма синхрон', href: '/inventory' }
    : { tone: days > 30 ? 'err' : days > staleDays ? 'warn' : 'ok', text: days === 0 ? 'днес' : `преди ${days} дни`, href: '/inventory' };
  const missing: Cell = h.missing.ok
    ? { tone: h.missing.missing ? 'warn' : 'ok', text: h.missing.missing ? `${nf.format(h.missing.missing)} липсват` : 'всичко е в Shopify', href: '/missing-products', title: h.missing.ok ? `${nf.format(h.missing.missingInStock)} с наличност · ${h.missing.categoriesWithMissing} категории` : undefined }
    : { tone: 'neutral', text: 'не е проверено', title: h.missing.error };
  const sku: Cell = h.sku.ok
    ? { tone: h.sku.conflicts ? 'err' : h.sku.toChange ? 'warn' : 'ok', text: h.sku.conflicts ? `${nf.format(h.sku.conflicts)} конфликта` : h.sku.toChange ? `${nf.format(h.sku.toChange)} стари` : 'завършена', href: '/sku-migration' }
    : { tone: 'neutral', text: 'не е проверено', title: h.sku.error };
  return [feed, inventory, missing, sku];
}

function navigate(href: string) {
  window.dispatchEvent(new CustomEvent('app:navigate', { detail: { href } }));
}

export function HomePage() {
  const [suppliers, setSuppliers] = useState<MissingSupplier[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [healthLoaded, setHealthLoaded] = useState(false);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthError, setHealthError] = useState('');

  useEffect(() => {
    getHealth()
      .then((data) => setHealth(data.snapshot))
      .catch((err) => setHealthError(err instanceof Error ? err.message : 'Състоянието не можа да се зареди.'))
      .finally(() => setHealthLoaded(true));
  }, []);

  async function onRefreshHealth() {
    setHealthBusy(true);
    setHealthError('');
    try {
      setHealth((await refreshHealth()).snapshot);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Проверката не бе изпълнена.');
    } finally {
      setHealthBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    getMissingSuppliers()
      .then((data) => {
        if (!alive) return;
        setSuppliers(data.suppliers.filter((item) => item.available));
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const supplierCount = loaded ? suppliers.length : '—';

  return (
    <DashboardLayout
      active="home"
      eyebrow="Операции"
      title="Табло"
      subtitle="Оперативен център за управление на каталога и доставчиците на Mebelcenter към онлайн магазина."
    >
      <section className="home-stats">
        <div className="home-stat">
          <span className="home-stat-label">Активни доставчици</span>
          <strong className="home-stat-value">{supplierCount}</strong>
          <span className="home-stat-hint">
            {suppliers.length ? suppliers.map((s) => s.name).join(' · ') : 'Зареждане…'}
          </span>
        </div>
        <div className="home-stat">
          <span className="home-stat-label">Оперативни модула</span>
          <strong className="home-stat-value">4</strong>
          <span className="home-stat-hint">Наличности · Липсващи продукти · Цени · SKU</span>
        </div>
        <div className="home-stat">
          <span className="home-stat-label">Състояние на системата</span>
          <strong className="home-stat-value home-stat-ok">
            <span className="dot-live" aria-hidden="true" />
            Активна
          </strong>
          <span className="home-stat-hint">Готова за работа</span>
        </div>
      </section>

      <section className="home-health">
        <div className="home-health-head">
          <div>
            <h2 className="home-section-title">Състояние по доставчик</h2>
            <p className="home-health-sub">
              {health ? `Проверено ${ago(health.generatedAt)} · обновява се автоматично всяка сутрин` : 'Още няма запазена проверка.'}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" disabled={healthBusy} onClick={() => void onRefreshHealth()}>
            {healthBusy ? 'Проверка… (до 1 мин)' : 'Обнови сега'}
          </button>
        </div>
        {healthError ? <p className="notice error">{healthError}</p> : null}
        {health ? (
          <div className="table-wrap home-health-table">
            <table>
              <thead>
                <tr><th>Доставчик</th><th>Фийд</th><th>Наличности</th><th>Нови продукти</th><th>SKU миграция</th></tr>
              </thead>
              <tbody>
                {Object.values(health.suppliers).map((h) => (
                  <tr key={h.key}>
                    <td><strong>{h.name}</strong><small>{h.vendor}</small></td>
                    {healthCells(h, health.staleSyncDays).map((cell, i) => (
                      <td key={i}>
                        {cell.href ? (
                          <button type="button" className={`health-pill is-${cell.tone}`} title={cell.title} onClick={() => navigate(cell.href!)}>{cell.text}</button>
                        ) : (
                          <span className={`health-pill is-${cell.tone}`} title={cell.title}>{cell.text}</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : healthLoaded && !healthError ? (
          <p className="home-empty">Натиснете „Обнови сега“, за да проверите фийдовете, наличностите, липсващите продукти и SKU миграцията.</p>
        ) : null}
      </section>

      <section className="home-modules">
        <h2 className="home-section-title">Модули</h2>
        <div className="home-module-grid">
          <button type="button" className="home-module" onClick={() => navigate('/inventory')}>
            <span className="home-module-ico">
              <InventoryIcon />
            </span>
            <span className="home-module-body">
              <span className="home-module-name">Наличности</span>
              <span className="home-module-desc">
                Обновявайте складовите количества от доставчиците към Shopify. Първо преглед, след това прилагане на промените.
              </span>
              <span className="home-module-cta">Отвори →</span>
            </span>
          </button>

          <button type="button" className="home-module" onClick={() => navigate('/missing-products')}>
            <span className="home-module-ico">
              <MissingIcon />
            </span>
            <span className="home-module-body">
              <span className="home-module-name">Липсващи продукти</span>
              <span className="home-module-desc">
                Проверете кои продукти от доставчиците липсват в Shopify по категория и подгответе CSV за импорт. Само преглед — без промени.
              </span>
              <span className="home-module-cta">Отвори →</span>
            </span>
          </button>

          <button type="button" className="home-module" onClick={() => navigate('/prices')}>
            <span className="home-module-ico">
              <PricesIcon />
            </span>
            <span className="home-module-body">
              <span className="home-module-name">Цени</span>
              <span className="home-module-desc">
                Преглед и безопасна актуализация на Shopify цените спрямо актуалните доставни цени от feed-а. Първо преглед, след това потвърждение.
              </span>
              <span className="home-module-cta">Отвори →</span>
            </span>
          </button>

          <button type="button" className="home-module" onClick={() => navigate('/sku-migration')}>
            <span className="home-module-ico">
              <SkuIcon />
            </span>
            <span className="home-module-body">
              <span className="home-module-name">Промяна на SKU</span>
              <span className="home-module-desc">
                Преглед и контролирана миграция от стария Shopify SKU към одобрения XML идентификатор за всеки доставчик.
              </span>
              <span className="home-module-cta">Отвори →</span>
            </span>
          </button>
        </div>
      </section>

      <section className="home-suppliers">
        <h2 className="home-section-title">Поддържани доставчици</h2>
        <div className="home-supplier-row">
          {suppliers.length ? (
            suppliers.map((s) => (
              <div className="home-supplier-chip" key={s.key}>
                <span className="home-supplier-name">{s.name}</span>
                <span className="home-supplier-meta">
                  {s.vendor}
                  {s.priceMultiplier ? ` · × ${s.priceMultiplier}` : ''}
                </span>
              </div>
            ))
          ) : (
            <p className="home-empty">{loaded ? 'Няма достъпни доставчици в текущата среда.' : 'Зареждане…'}</p>
          )}
        </div>
      </section>
    </DashboardLayout>
  );
}
