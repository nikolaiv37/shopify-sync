type P = { className?: string; size?: number };
const base = (size = 18) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true,
});

export const SearchIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;
export const CheckIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M20 6 9 17l-5-5" /></svg>;
export const AlertIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M12 3 2 20h20L12 3z" /><path d="M12 10v4" /><path d="M12 17.5v.01" /></svg>;
export const InfoIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.5v.01" /></svg>;
export const ClockIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
export const UploadIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M5 20h14" /></svg>;
export const DownloadIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M5 20h14" /></svg>;
export const RefreshIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16" /><path d="M20 20v-4h-4" /></svg>;
export const StoreIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M3 9l1.5-5h15L21 9" /><path d="M4 9v11h16V9" /><path d="M3 9h18" /><path d="M9 20v-6h6v6" /></svg>;
export const ExternalIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" /></svg>;
export const BoxIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M21 8 12 3 3 8v8l9 5 9-5V8z" /><path d="m3 8 9 5 9-5" /><path d="M12 13v8" /></svg>;
export const TagIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M20.6 12.5 12.5 20.6a1.9 1.9 0 0 1-2.7 0l-6.4-6.4a1.9 1.9 0 0 1-.5-1.7l1-5.6a1.9 1.9 0 0 1 1.6-1.6l5.6-1a1.9 1.9 0 0 1 1.7.5l6.4 6.4a1.9 1.9 0 0 1 0 2.8Z" /><circle cx="8.5" cy="8.5" r="1.4" /></svg>;
export const MenuIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M4 7h16M4 12h16M4 17h16" /></svg>;
export const LogoutIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></svg>;
export const ArrowRightIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>;
export const SparkIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>;
export const PercentIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M19 5 5 19" /><circle cx="7" cy="7" r="2.5" /><circle cx="17" cy="17" r="2.5" /></svg>;
export const TrendUpIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>;
export const LayersIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="m12 3 9 5-9 5-9-5 9-5z" /><path d="m3 13 9 5 9-5" /></svg>;
export const XIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M18 6 6 18M6 6l12 12" /></svg>;
export const EyeOffIcon = ({ className, size }: P) => <svg className={className} {...base(size)}><path d="M3 3l18 18" /><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.3 2.4-2.6 3.7M6.6 6.6C4.6 8 3.3 10.1 2 12c1 2.5 5 7 10 7 1.6 0 3.1-.4 4.4-1.1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>;
