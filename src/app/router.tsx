import { AutomationPage } from '../pages/AutomationPage';
import { HomePage } from '../pages/HomePage';
import { InventorySyncPage } from '../pages/InventorySyncPage';
import { JournalPage } from '../pages/JournalPage';
import { LoginPage } from '../pages/LoginPage';
import { MissingProductsPage } from '../pages/MissingProductsPage';
import { PriceSignalsPage } from '../pages/PriceSignalsPage';
import { PricesPage } from '../pages/PricesPage';
import { QualityPage } from '../pages/QualityPage';
import { SkuMigrationPage } from '../pages/SkuMigrationPage';
import { TranslationsPage } from '../pages/TranslationsPage';

export type RouteName = 'login' | 'home' | 'inventory' | 'missing' | 'prices' | 'sku' | 'automation' | 'signals' | 'translations' | 'quality' | 'journal';

export function getRoute(pathname = window.location.pathname): RouteName {
  const normalized = pathname.startsWith('/app/') ? pathname.slice('/app'.length) : pathname;
  if (normalized === '/' || normalized === '/login') return 'login';
  if (normalized.startsWith('/missing-products')) return 'missing';
  if (normalized.startsWith('/inventory')) return 'inventory';
  if (normalized.startsWith('/price-signals')) return 'signals';
  if (normalized.startsWith('/prices')) return 'prices';
  if (normalized.startsWith('/sku-migration')) return 'sku';
  if (normalized.startsWith('/automation')) return 'automation';
  if (normalized.startsWith('/translations')) return 'translations';
  if (normalized.startsWith('/quality')) return 'quality';
  if (normalized.startsWith('/journal')) return 'journal';
  return 'home';
}

export function appPath(pathname: string) {
  if (!import.meta.env.DEV) return pathname;
  if (pathname === '/') return '/app/';
  return `/app${pathname}`;
}

export function renderRoute(route: RouteName) {
  if (route === 'login') return <LoginPage />;
  if (route === 'missing') return <MissingProductsPage />;
  if (route === 'inventory') return <InventorySyncPage />;
  if (route === 'prices') return <PricesPage />;
  if (route === 'sku') return <SkuMigrationPage />;
  if (route === 'automation') return <AutomationPage />;
  if (route === 'signals') return <PriceSignalsPage />;
  if (route === 'translations') return <TranslationsPage />;
  if (route === 'quality') return <QualityPage />;
  if (route === 'journal') return <JournalPage />;
  return <HomePage />;
}
