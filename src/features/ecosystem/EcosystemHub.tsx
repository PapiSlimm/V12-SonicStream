/**
 * V12 Ecosystem Hub (2026-12) — the in-app switchboard for the whole V12
 * ecosystem. Reads the signed-in user's entitlements from
 * GET /api/ecosystem/entitlements and lets them jump into any app they can
 * access. "Open" mints a short-lived SSO handoff token (POST /api/ecosystem/sso)
 * on the shared JWT_SECRET and opens the target app with it, so a single
 * SonicStream login carries across the ecosystem once each app wires the
 * drop-in (see the integration blueprint).
 */
import { useEffect, useState, useCallback } from 'react';
import { Globe, ExternalLink, Lock, CheckCircle2, Loader2 } from 'lucide-react';
import { getToken } from '../../lib/sonicAuth';

interface EcoApp {
  slug: string;
  name: string;
  category: string;
  url: string;
  blurb: string;
  entitled: boolean;
}

interface EntitlementsResponse {
  tier: string;
  isAdmin: boolean;
  apps: EcoApp[];
}

export const EcosystemHub = () => {
  const [apps, setApps] = useState<EcoApp[]>([]);
  const [tier, setTier] = useState<string>('free');
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ecosystem/entitlements', {
        headers: { Authorization: `Bearer ${getToken()}`, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`Failed to load ecosystem (${res.status})`);
      const data: EntitlementsResponse = await res.json();
      setApps(data.apps || []);
      setTier(data.tier || 'free');
      setIsAdmin(!!data.isAdmin);
    } catch (e: any) {
      setError(e?.message || 'Could not load the V12 ecosystem.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openApp = async (app: EcoApp) => {
    if (!app.entitled) {
      window.open(app.url, '_blank', 'noopener');
      return;
    }
    setOpening(app.slug);
    try {
      const res = await fetch('/api/ecosystem/sso', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${getToken()}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ app: app.slug }),
      });
      const data = await res.json().catch(() => ({}));
      const dest = res.ok && data?.url ? data.url : app.url;
      window.open(dest, '_blank', 'noopener');
    } catch {
      window.open(app.url, '_blank', 'noopener');
    } finally {
      setOpening(null);
    }
  };

  const entitledCount = apps.filter((a) => a.entitled).length;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        {/* Header */}
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 rounded-xl bg-gradient-to-br from-[#c81e3a] to-[#7a1020]">
            <Globe className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">V12 Ecosystem</h1>
        </div>
        <p className="text-zinc-400 max-w-2xl mb-8">
          Every V12 app, one sign-in. Open the apps included in your plan, and
          explore the rest of the ecosystem.
          {!loading && (
            <span className="block mt-2 text-sm text-zinc-500">
              Plan: <span className="text-zinc-300 font-medium capitalize">{tier}</span>
              {' · '}
              <span className="text-emerald-400 font-medium">{entitledCount}</span> app
              {entitledCount === 1 ? '' : 's'} connected
              {isAdmin && <span className="ml-2 text-[#e2536a] font-medium">· admin: all access</span>}
            </span>
          )}
        </p>

        {loading && (
          <div className="flex items-center gap-2 text-zinc-400 py-16 justify-center">
            <Loader2 className="w-5 h-5 animate-spin" />
            Loading your ecosystem…
          </div>
        )}

        {error && !loading && (
          <div className="rounded-lg border border-red-900/50 bg-red-950/30 text-red-300 px-4 py-3 mb-6">
            {error}{' '}
            <button onClick={load} className="underline hover:text-red-200">
              Retry
            </button>
          </div>
        )}

        {!loading && !error && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {apps.map((app) => (
              <div
                key={app.slug}
                className={`group relative rounded-2xl border p-5 flex flex-col transition-colors ${
                  app.entitled
                    ? 'border-zinc-800 bg-zinc-900/60 hover:border-[#c81e3a]/60'
                    : 'border-zinc-800/60 bg-zinc-900/30'
                }`}
              >
                <div className="flex items-start justify-between mb-2">
                  <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                    {app.category}
                  </span>
                  {app.entitled ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
                      <Lock className="w-3.5 h-3.5" /> Not in plan
                    </span>
                  )}
                </div>
                <h3 className="text-lg font-semibold text-zinc-100">{app.name}</h3>
                <p className="text-sm text-zinc-400 mt-1 mb-4 flex-1">{app.blurb}</p>
                <button
                  onClick={() => openApp(app)}
                  disabled={opening === app.slug}
                  className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-60 ${
                    app.entitled
                      ? 'bg-[#c81e3a] hover:bg-[#a81830] text-white'
                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                  }`}
                >
                  {opening === app.slug ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ExternalLink className="w-4 h-4" />
                  )}
                  {app.entitled ? 'Open' : 'Preview'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default EcosystemHub;
