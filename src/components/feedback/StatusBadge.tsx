import type { ReactNode } from 'react';

export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'brand' | 'neutral' | 'outline';

export function Pill({ tone = 'neutral', dot = false, title, children }: { tone?: Tone; dot?: boolean; title?: string; children: ReactNode }) {
  const cls = ['pill', tone !== 'neutral' ? `is-${tone}` : '', dot ? 'pill-dot' : ''].filter(Boolean).join(' ');
  return <span className={cls} title={title}>{children}</span>;
}
