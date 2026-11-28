import { useEffect, useState, type ReactNode } from 'react';
import { logout } from '../../lib/api';
import { appPath } from '../../app/router';
import { navigate } from '../../lib/format';
import { useHealth } from '../../lib/useHealth';
import { BrandLogo } from './BrandLogo';
import { AutomationIcon, HomeIcon, InventoryIcon, JournalIcon, MissingIcon, PricesIcon, QualityIcon, SignalIcon, SkuIcon, TranslateIcon } from './NavIcons';
import { ExternalIcon, LogoutIcon, MenuIcon } from '../ui/Icons';

export type NavKey = 'home' | 'inventory' | 'missing' | 'prices' | 'sku' | 'automation' | 'signals' | 'translations' | 'quality' | 'journal';

type Props = {
  active: NavKey;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
};

const compact = { format: (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}k` : String(n)) };

export function DashboardLayout({ active, title, subtitle, actions, children }: Props) {
  const [navOpen, setNavOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { snapshot } = useHealth();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => { document.title = `${title} · Mebelcenter Операции`; }, [title]);

  const suppliers = snapshot ? Object.values(snapshot.suppliers) : [];
  const missingInStock = suppliers.reduce((sum, s) => sum + (s.missing.ok ? s.missing.missingInStock : 0), 0);
  const oldSkus = suppliers.reduce((sum, s) => sum + (s.sku.ok ? s.sku.toChange : 0), 0);
  const staleSync = suppliers.filter((s) => s.inventory.stale).length;

  type Item = { key: NavKey; href: string; label: string; icon: ReactNode; badge?: string; warn?: boolean };
  const sections: Array<{ title: string | null; items: Item[] }> = [
    { title: null, items: [
      { key: 'home', href: '/dashboard', label: 'Табло', icon: <HomeIcon className="nav-ico" /> },
      { key: 'journal', href: '/journal', label: 'Журнал', icon: <JournalIcon className="nav-ico" /> },
    ] },
    { title: 'Каталог', items: [
      { key: 'inventory', href: '/inventory', label: 'Наличности', icon: <InventoryIcon className="nav-ico" />, badge: staleSync ? `${staleSync}` : undefined, warn: true },
      { key: 'missing', href: '/missing-products', label: 'Липсващи продукти', icon: <MissingIcon className="nav-ico" />, badge: missingInStock ? compact.format(missingInStock) : undefined },
      { key: 'quality', href: '/quality', label: 'Качество', icon: <QualityIcon className="nav-ico" /> },
      { key: 'translations', href: '/translations', label: 'Преводи', icon: <TranslateIcon className="nav-ico" /> },
      { key: 'sku', href: '/sku-migration', label: 'Промяна на SKU', icon: <SkuIcon className="nav-ico" />, badge: oldSkus ? `${oldSkus}` : undefined },
    ] },
    { title: 'Цени', items: [
      { key: 'prices', href: '/prices', label: 'Цени и промоции', icon: <PricesIcon className="nav-ico" /> },
      { key: 'signals', href: '/price-signals', label: 'Ценови сигнали', icon: <SignalIcon className="nav-ico" /> },
    ] },
    { title: 'Настройки', items: [
      { key: 'automation', href: '/automation', label: 'Автоматизация', icon: <AutomationIcon className="nav-ico" /> },
    ] },
  ];

  async function onLogout() {
    await logout().catch(() => undefined);
    window.location.href = appPath('/');
  }

  function go(href: string) {
    setNavOpen(false);
    navigate(href);
    window.scrollTo({ top: 0 });
  }

  return (
    <div className={`app-shell${navOpen ? ' nav-open' : ''}`}>
      {navOpen ? <div className="nav-scrim" onClick={() => setNavOpen(false)} /> : null}
      <aside className="sidebar">
        <div className="sidebar-brand"><BrandLogo /></div>
        <nav className="nav" aria-label="Навигация">
          {sections.map((section, i) => (
            <div key={i} className="nav">
              {section.title ? <p className="sidebar-section">{section.title}</p> : null}
              {section.items.map((item) => (
                <button key={item.key} className={`nav-item${active === item.key ? ' active' : ''}`} type="button" aria-current={active === item.key ? 'page' : undefined} onClick={() => go(item.href)}>
                  {item.icon}{item.label}
                  {item.badge ? <span className={`nav-badge${item.warn ? ' is-warn' : ''}`}>{item.badge}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <a className="store-link" href="https://admin.shopify.com" target="_blank" rel="noreferrer">
            <span className="store-dot" aria-hidden="true" />
            <span>Shopify админ<small>Отвори магазина</small></span>
            <ExternalIcon size={14} className="faint" />
          </a>
          <button className="nav-item" type="button" onClick={() => void onLogout()}>
            <LogoutIcon className="nav-ico" />Изход
          </button>
        </div>
      </aside>

      <main className="main">
        <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
          <div className="row" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
            <button className="icon-btn menu-btn" type="button" aria-label="Меню" onClick={() => setNavOpen(true)}><MenuIcon size={18} /></button>
            <div className="topbar-text">
              <h1>{title}</h1>
              {subtitle ? <p className="topbar-sub">{subtitle}</p> : null}
            </div>
          </div>
          {actions ? <div className="topbar-actions">{actions}</div> : null}
        </header>
        <div className="page">{children}</div>
      </main>
    </div>
  );
}
