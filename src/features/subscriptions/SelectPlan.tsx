import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { SUBSCRIPTION_TIERS } from '../../constants/pricing';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../api/apiFetch';
import { cn } from '../../utils/cn';

/**
 * Mandatory plan selection (route: /select-plan).
 * New signups land here and cannot access the rest of the site until they pick
 * a package (AppRouter gates everything behind `onboarded`). Free activates
 * instantly; paid tiers go through Stripe Checkout and complete on the webhook.
 */
export const SelectPlan = () => {
  const navigate = useNavigate();
  const { user, refreshUser, logout } = useAuth();
  const [params] = useSearchParams();
  const [cycle, setCycle] = useState<'month' | 'year'>('month');
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activating = params.get('status') === 'activating';

  const tiers = Object.values(SUBSCRIPTION_TIERS) as any[];

  useEffect(() => {
    if (user && (user as any).onboarded !== 0) navigate('/dashboard', { replace: true });
  }, [user, navigate]);

  useEffect(() => {
    if (!activating) return;
    let tries = 0;
    const iv = setInterval(async () => {
      tries += 1;
      try { await refreshUser(); } catch { /* ignore */ }
      if (tries > 12) clearInterval(iv);
    }, 2000);
    return () => clearInterval(iv);
  }, [activating, refreshUser]);

  const chooseFree = async () => {
    setLoading('free'); setError(null);
    try {
      await apiFetch('/api/billing/select-free', { method: 'POST', body: JSON.stringify({}) });
      await refreshUser();
      navigate('/dashboard', { replace: true });
    } catch {
      setError('Could not activate the Free plan — please try again.');
      setLoading(null);
    }
  };

  const choosePaid = async (tierId: string) => {
    setLoading(tierId); setError(null);
    try {
      const { url } = await apiFetch<{ url: string }>('/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ tier: tierId, cycle, onboarding: true }),
      });
      if (url) { window.location.href = url; return; }
      throw new Error('no url');
    } catch {
      setError('Could not start checkout — please try again.');
      setLoading(null);
    }
  };

  if (activating) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-6">
        <div className="text-center">
          <div className="w-10 h-10 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="font-bold">Activating your plan…</p>
          <p className="text-sm text-zinc-400 mt-1">One moment while we confirm your subscription.</p>
          <p className="text-xs text-zinc-500 mt-2">Afterwards, manage your card, invoices or cancel anytime from <b>Billing</b> in your profile menu.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-white px-4 py-12">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-8">
          <h1 className="text-3xl sm:text-4xl font-black tracking-tight">Choose your plan</h1>
          <p className="text-zinc-400 mt-2">Pick a package to unlock SonicStream. You can upgrade anytime.</p>
          <div className="inline-flex items-center gap-2 mt-5 text-[11px] font-bold uppercase tracking-widest">
            <button onClick={() => setCycle('month')} className={cn('px-3 py-1.5 rounded-full transition-colors', cycle === 'month' ? 'bg-white text-black' : 'bg-white/10 text-zinc-300 hover:bg-white/20')}>Monthly</button>
            <button onClick={() => setCycle('year')} className={cn('px-3 py-1.5 rounded-full transition-colors', cycle === 'year' ? 'bg-white text-black' : 'bg-white/10 text-zinc-300 hover:bg-white/20')}>Annual · save 20%</button>
          </div>
        </div>

        {error && (
          <div className="max-w-md mx-auto mb-6 bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-xl px-4 py-3 text-center">{error}</div>
        )}

        <div className="grid gap-5 md:grid-cols-3 lg:grid-cols-5">
          {tiers.map((t) => {
            const price = cycle === 'year' ? t.annuallyPrice : t.price;
            const isFree = t.id === 'free';
            const busy = loading === t.id;
            return (
              <div key={t.id} className="flex flex-col rounded-2xl border border-white/10 bg-zinc-900/60 p-5">
                <h3 className="text-lg font-black">{t.name}</h3>
                <div className="mt-2 mb-1">
                  <span className="text-3xl font-black font-mono">${price}</span>
                  <span className="text-xs text-zinc-500">/mo{cycle === 'year' ? ' billed yearly' : ''}</span>
                </div>
                <p className="text-[11px] text-emerald-400 font-bold mb-3">{t.limits?.marketplaceCommission}% marketplace commission</p>
                <ul className="space-y-1.5 text-xs text-zinc-300 flex-1">
                  {(t.features || []).slice(0, 5).map((f: string, i: number) => (
                    <li key={i} className="leading-snug">• {f}</li>
                  ))}
                </ul>
                <button
                  disabled={busy || loading !== null}
                  onClick={() => (isFree ? chooseFree() : choosePaid(t.id))}
                  className={cn('mt-4 w-full py-3 rounded-xl text-[11px] font-black uppercase tracking-widest transition-colors disabled:opacity-50',
                    isFree ? 'bg-white/10 hover:bg-white/20 text-white' : 'bg-emerald-500 hover:bg-emerald-400 text-black')}
                >
                  {busy ? 'Please wait…' : isFree ? 'Start Free' : `Choose ${t.name}`}
                </button>
              </div>
            );
          })}
        </div>

        <div className="text-center mt-8">
          <button onClick={() => { logout(); navigate('/'); }} className="text-xs text-zinc-500 hover:text-zinc-300 underline">Log out</button>
        </div>
      </div>
    </div>
  );
};

export default SelectPlan;
