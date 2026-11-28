export const nf = new Intl.NumberFormat('bg-BG');
export const fmt = (n: unknown) => nf.format(Number(n) || 0);
const eurFmt = new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const eur = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : eurFmt.format(n));
export const pct = (n: number, digits = 0) => `${(n * 100).toFixed(digits)}%`;

export function ago(iso?: string | null) {
  if (!iso) return '—';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'току-що';
  if (minutes < 60) return `преди ${minutes} мин`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `преди ${hours} ч`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'вчера' : `преди ${days} дни`;
}

export function daysSince(iso?: string | null) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

export const shortDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('bg-BG', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export function navigate(href: string) {
  window.dispatchEvent(new CustomEvent('app:navigate', { detail: { href } }));
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function csvCell(value: unknown) {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function toCsv(header: string[], rows: unknown[][]) {
  return '﻿' + [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
}

export const SUPPLIER_NAMES: Record<string, string> = { megapap: 'MegaPap', b2bmarkt: 'B2BMarkt', symetron: 'Symetron' };
export const SUPPLIER_INITIALS: Record<string, string> = { megapap: 'MP', b2bmarkt: 'B2', symetron: 'SY' };
