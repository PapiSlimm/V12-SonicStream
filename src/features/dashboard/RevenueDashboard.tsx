import { useState } from 'react';
import { Wallet, Clock, Banknote, Receipt } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, json } from '../../api/apiFetch';
import { EmptyState, Loading, PageHeader, Panel, Stat, day, money, useRemote } from '../../shared/ui/Page';

const Rows = ({ rows }: { rows: { id: string; title: string; sub: string; amount: string; status?: string }[] }) => (
  <ul className="divide-y divide-white/5">
    {rows.map(r => (
      <li key={r.id} className="py-4 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="font-semibold text-white truncate">{r.title}</p>
          <p className="text-xs text-zinc-500">{r.sub}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="font-bold text-white tabular-nums">{r.amount}</p>
          {r.status && <p className="text-xs text-zinc-500 capitalize">{r.status}</p>}
        </div>
      </li>
    ))}
  </ul>
);

export const RevenueDashboard = () => {
  const balance = useRemote<{ balance: number; pending: number }>('/api/royalties/balance');
  const entries = useRemote<any[]>('/api/royalties/entries');
  const payouts = useRemote<any[]>('/api/payouts');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);

  const requestPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(amount);
    if (!(value > 0)) { toast.error('Enter the amount you want to withdraw.'); return; }
    setSending(true);
    try {
      await apiFetch('/api/payouts/request', { method: 'POST', ...json({ amount: value, method: 'stripe' }) });
      toast.success('Payout requested. It shows as pending until it is approved.');
      setAmount('');
      balance.reload(); payouts.reload();
    } catch (err: any) {
      let message = 'The payout could not be requested.';
      try { message = JSON.parse(err?.message)?.error || message; } catch { /* keep the plain message */ }
      toast.error(typeof message === 'string' ? message : 'The payout could not be requested.');
    } finally { setSending(false); }
  };

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Money" title="Revenue">What you have earned, what is still clearing, and what has been paid out.</PageHeader>

      <div className="grid sm:grid-cols-2 gap-6">
        <Stat label="Available balance" value={balance.loading ? '…' : balance.error ? '—' : money(balance.data?.balance)} icon={Wallet} />
        <Stat label="Pending" value={balance.loading ? '…' : balance.error ? '—' : money(balance.data?.pending)} icon={Clock} />
      </div>

      <div className="grid lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2">
          <Panel title="Earnings">
            {entries.loading ? <Loading /> : entries.error ? <EmptyState icon={Receipt} title="Your earnings could not be loaded">Please refresh the page.</EmptyState>
              : !entries.data?.length ? <EmptyState icon={Receipt} title="No earnings yet" to="/marketplace" cta="List something to sell">Every sale, booking and royalty is recorded here.</EmptyState>
                : <Rows rows={entries.data.map((e: any) => ({
                  id: String(e.id), title: e.description || e.sourceType || e.type || 'Entry', sub: day(e.createdAt),
                  amount: money(e.entryAmount ?? e.amount), status: e.status,
                }))} />}
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel title="Withdraw">
            <form onSubmit={requestPayout} className="space-y-4">
              <label className="block text-sm text-zinc-400">Amount in US dollars
                <input type="number" min="1" step="0.01" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)}
                  className="mt-2 w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50" />
              </label>
              <button disabled={sending || !balance.data?.balance} className="w-full py-3 rounded-2xl bg-white text-black font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-zinc-200 transition-colors">
                {sending ? 'Requesting…' : 'Request payout'}
              </button>
            </form>
          </Panel>
          <Panel title="Payouts">
            {payouts.loading ? <Loading /> : !payouts.data?.length ? <EmptyState icon={Banknote} title={payouts.error ? 'Payouts could not be loaded' : 'No payouts yet'} />
              : <Rows rows={payouts.data.map((p: any) => ({ id: String(p.id), title: 'Payout', sub: day(p.createdAt || p.requestedAt), amount: money(p.amount), status: p.status }))} />}
          </Panel>
        </div>
      </div>
    </div>
  );
};
