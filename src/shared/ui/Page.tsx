import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, type LucideIcon } from 'lucide-react';
import { apiFetch } from '../../api/apiFetch';

export const money = (n: unknown) => Number(n || 0).toLocaleString(undefined, { style: 'currency', currency: 'USD' });

export const day = (value: unknown) => {
  const text = String(value ?? '');
  const d = new Date(/^\d{4}-\d\d-\d\d$/.test(text) ? `${text}T12:00` : text); // a bare date is read as UTC and would show the day before
  return Number.isNaN(d.getTime()) ? 'Date to be announced' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
};

/** Loads one of our own endpoints. `error` is set rather than showing anything invented when it cannot be reached. */
export function useRemote<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!!url);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    let on = true;
    setLoading(true); setError(false);
    apiFetch<T>(url).then(d => on && setData(d)).catch(() => { if (on) { setData(null); setError(true); } }).finally(() => on && setLoading(false));
    return () => { on = false; };
  }, [url, tick]);
  return { data, loading, error, reload: useCallback(() => setTick(t => t + 1), []) };
}

export const PageHeader = ({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) => (
  <header className="space-y-3">
    {eyebrow && <p className="text-xs font-bold uppercase tracking-widest text-emerald-400">{eyebrow}</p>}
    <h1 className="text-4xl md:text-5xl font-black text-white tracking-tight">{title}</h1>
    {children && <p className="text-zinc-400 max-w-2xl">{children}</p>}
  </header>
);

export const Panel = ({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) => (
  <section className="bg-zinc-900/50 border border-white/5 rounded-3xl p-6 md:p-8 space-y-6">
    {(title || action) && (
      <div className="flex items-center justify-between gap-4">
        {title && <h2 className="text-xl font-bold text-white">{title}</h2>}
        {action}
      </div>
    )}
    {children}
  </section>
);

export const Stat = ({ label, value, icon: Icon }: { label: string; value: ReactNode; icon: LucideIcon }) => (
  <div className="bg-zinc-900/50 border border-white/5 rounded-3xl p-6 space-y-4">
    <div className="w-11 h-11 rounded-2xl bg-white/5 text-emerald-400 flex items-center justify-center"><Icon size={20} /></div>
    <div>
      <p className="text-sm text-zinc-400">{label}</p>
      <p className="text-3xl font-black text-white tracking-tight">{value}</p>
    </div>
  </div>
);

export const EmptyState = ({ icon: Icon, title, children, to, cta }: { icon: LucideIcon; title: string; children?: ReactNode; to?: string; cta?: string }) => (
  <div className="py-14 px-6 text-center space-y-4 border border-dashed border-white/10 rounded-3xl">
    <Icon size={36} className="mx-auto text-zinc-600" />
    <p className="text-lg font-bold text-white">{title}</p>
    {children && <p className="text-sm text-zinc-400 max-w-md mx-auto">{children}</p>}
    {to && cta && (
      <Link to={to} className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white text-black text-sm font-bold hover:bg-zinc-200 transition-colors">
        {cta} <ArrowRight size={16} />
      </Link>
    )}
  </div>
);

export const Loading = () => <div className="h-40 rounded-3xl bg-zinc-900/50 border border-white/5 animate-pulse" aria-label="Loading" />;

/** Artwork the owner uploaded, or a plain tile. Never a stock photo standing in for someone's work. */
export const Artwork = ({ src, alt, icon: Icon, className = '' }: { src?: string | null; alt: string; icon: LucideIcon; className?: string }) =>
  src ? <img src={src} alt={alt} loading="lazy" className={`object-cover ${className}`} />
    : <div role="img" aria-label={alt} className={`bg-gradient-to-br from-zinc-800 to-zinc-900 text-zinc-600 flex items-center justify-center ${className}`}><Icon size={32} /></div>;
