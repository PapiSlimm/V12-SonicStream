import { useEffect, useState } from 'react';
import { AlertTriangle, Music, Printer, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, json } from '../../api/apiFetch';
import { EmptyState, Loading, PageHeader, Panel, Stat, useRemote } from '../../shared/ui/Page';
import { PrintProfitDashboard } from './PrintProfitDashboard';

const KEY = 'highlight_activity_threshold';

export const V12AdminDashboard = () => {
  const [printing, setPrinting] = useState(false);
  const stats = useRemote<{ users: number; tracks: number }>('/api/admin/stats');
  const pending = useRemote<any[]>('/api/admin/pending-tracks');
  const claims = useRemote<any[]>('/api/admin/compliance/takedowns');
  const settings = useRemote<Record<string, string>>('/api/admin/settings');
  const [threshold, setThreshold] = useState('10');
  useEffect(() => { if (settings.data?.[KEY]) setThreshold(String(settings.data[KEY])); }, [settings.data]);

  const act = async (work: Promise<unknown>, done: string) => {
    try { await work; toast.success(done); } catch { toast.error('That did not save. Please try again.'); }
  };
  const review = (id: string, yes: boolean) =>
    act(apiFetch(`/api/admin/${yes ? 'approve' : 'reject'}-track/${id}`, { method: 'POST' }), yes ? 'Track approved.' : 'Track rejected.').then(() => { pending.reload(); stats.reload(); });

  const decide = (id: number, remove: boolean) => {
    if (remove && !window.confirm('Remove this track from SonicStream?')) return;
    act(apiFetch(`/api/admin/compliance/takedown/${id}/${remove ? 'approve' : 'reject'}`, { method: 'POST' }), remove ? 'Track removed.' : 'Claim dismissed.').then(() => claims.reload());
  };
  const claimant = (c: any) => { try { return JSON.parse(c.adminNotes) || {}; } catch { return {}; } };

  if (printing) return <PrintProfitDashboard onBack={() => setPrinting(false)} />;
  const n = (v?: number) => stats.loading ? '…' : v == null ? '—' : Number(v).toLocaleString();

  return (
    <div className="space-y-8 py-6">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <PageHeader eyebrow="Admin" title="Control Center">What is happening on SonicStream right now.</PageHeader>
        <button onClick={() => setPrinting(true)} className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white/10 text-white font-bold hover:bg-white/20"><Printer size={18} /> Print profits</button>
      </div>
      <div className="grid sm:grid-cols-3 gap-6">
        <Stat label="Members" value={n(stats.data?.users)} icon={Users} />
        <Stat label="Tracks" value={n(stats.data?.tracks)} icon={Music} />
        <Stat label="Waiting for review" value={pending.loading ? '…' : pending.error ? '—' : pending.data?.length ?? 0} icon={AlertTriangle} />
      </div>
      <Panel title="Tracks to review">
        {pending.loading ? <Loading /> : !pending.data?.length ? <EmptyState icon={Music} title={pending.error ? 'The review list could not be loaded' : 'Nothing is waiting for review'} /> : (
          <ul className="divide-y divide-white/5">
            {pending.data.map((t: any) => (
              <li key={t.id} className="py-4 flex flex-wrap items-center justify-between gap-4">
                <div><p className="font-bold text-white">{t.title}</p><p className="text-sm text-zinc-400">{t.artistName || t.displayArtistName || ''}</p></div>
                <div className="flex gap-2">
                  <button onClick={() => review(t.id, true)} className="px-4 py-2 rounded-xl bg-white text-black text-sm font-bold">Approve</button>
                  <button onClick={() => review(t.id, false)} className="px-4 py-2 rounded-xl bg-white/5 text-zinc-300 text-sm font-bold">Reject</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Copyright claims">
        {claims.loading ? <Loading /> : !claims.data?.length ? <EmptyState icon={AlertTriangle} title={claims.error ? 'The claims could not be loaded' : 'No copyright claims to review'} /> : (
          <ul className="divide-y divide-white/5">
            {claims.data.map((c: any) => (
              <li key={c.id} className="py-4 flex flex-wrap items-center justify-between gap-4">
                <div className="max-w-xl"><p className="font-bold text-white">{c.trackTitle || `${claimant(c).trackTitle} (no exact match)`}</p><p className="text-sm text-zinc-400">{c.reporterEmail || claimant(c).claimantEmail}: {c.reason}</p></div>
                <div className="flex gap-2">
                  {c.trackId && <button onClick={() => decide(c.id, true)} className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-bold">Remove track</button>}
                  <button onClick={() => decide(c.id, false)} className="px-4 py-2 rounded-xl bg-white/5 text-zinc-300 text-sm font-bold">Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Event highlights">
        <label className="block text-sm text-zinc-400">Reactions needed before a highlight is saved: <span className="font-bold text-white">{threshold}</span>
          <input type="range" min="1" max="50" value={threshold} onChange={e => setThreshold(e.target.value)} className="mt-4 w-full accent-emerald-500" />
        </label>
        <button onClick={() => act(apiFetch('/api/admin/settings', { method: 'POST', ...json({ [KEY]: threshold }) }), 'Saved.')} className="px-5 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200">Save</button>
      </Panel>
    </div>
  );
};
