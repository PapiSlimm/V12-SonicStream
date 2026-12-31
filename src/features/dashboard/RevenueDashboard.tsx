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

interface Summary {
  enabled: boolean; availableCents: number; pendingCents: number; heldCents: number; minimumCents: number; holdDays: number;
  connect: { connected: boolean; ready: boolean };
}
const errorText = (err: any, fallback: string) => err?.message || fallback;

export const RevenueDashboard = () => {
  const summary = useRemote<Summary>('/api/payouts/summary');
  const entries = useRemote<any[]>('/api/royalties/entries');
  const payouts = useRemote<any[]>('/api/payouts');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const s = summary.data;
  const show = (cents?: number) => summary.loading ? '…' : summary.error ? '—' : money((cents ?? 0) / 100);

  const open = async (path: string) => {
    setSending(true);
    try { window.location.href = (await apiFetch<{ url: string }>(path, { method: 'POST' })).url; }
    catch (err) { toast.error(errorText(err, 'Stripe could not be opened. Please try again.')); setSending(false); }
  };

  const requestPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(amount);
    if (!(value > 0)) { toast.error('Enter the amount you want to withdraw.'); return; }
    setSending(true);
    try {
      const body = json({ amount: value });
      const r = await apiFetch<{ status: string }>('/api/payouts/request', { method: 'POST', ...body, headers: { ...(body as any).headers, 'Idempotency-Key': requestKey } });
      if (r.status === 'failed') toast.error('Stripe could not send this payout. The money is back in your balance.');
      else toast.success(r.status === 'completed' ? 'Sent to your Stripe payout account.' : 'Payout requested. It shows as pending until it is approved.');
      setAmount(''); setRequestKey(crypto.randomUUID());
      summary.reload(); entries.reload(); payouts.reload();
    } catch (err: any) {
      toast.error(errorText(err, 'The payout could not be requested.'));
    } finally { setSending(false); }
  };

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Money" title="Revenue">What you have earned, what is still clearing, and what has been paid out.</PageHeader>

      <div className="grid sm:grid-cols-2 gap-6">
        <Stat label="Available balance" value={show(s?.availableCents)} icon={Wallet} />
        <Stat label={`Clearing (${s?.holdDays ?? 7} days)`} value={show(s?.pendingCents)} icon={Clock} />
      </div>
      {!!s?.heldCents && <p className="text-sm text-amber-400">{money(s.heldCents / 100)} is on hold because a buyer disputed a payment. It comes back if the dispute is won.</p>}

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
            {!s ? (summary.loading ? <Loading /> : <p className="text-sm text-zinc-400">Your balance could not be loaded. Please refresh the page.</p>)
            : !s.enabled ? <p className="text-sm text-zinc-400">Withdrawals are not switched on yet. Your earnings are safe and will be here when they are.</p>
            : !s.connect.ready ? (
              <div className="space-y-4">
                <p className="text-sm text-zinc-400">{s.connect.connected ? 'Stripe still needs some details before it can pay you.' : 'Connect a bank account or debit card through Stripe to get paid.'}</p>
                <button onClick={() => open('/api/payouts/connect')} disabled={sending} className="w-full py-3 rounded-2xl bg-white text-black font-bold disabled:opacity-40 hover:bg-zinc-200 transition-colors">
                  {sending ? 'Opening Stripe…' : s.connect.connected ? 'Finish setup' : 'Set up payouts'}
                </button>
              </div>
            ) : <form onSubmit={requestPayout} className="space-y-4">
              <label className="block text-sm text-zinc-400">Amount in US dollars
                <input type="number" min={s.minimumCents / 100} step="0.01" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)}
                  className="mt-2 w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50" />
              </label>
              <button disabled={sending || s.availableCents < s.minimumCents} className="w-full py-3 rounded-2xl bg-white text-black font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-zinc-200 transition-colors">
                {sending ? 'Requesting…' : 'Request payout'}
              </button>
              <p className="text-xs text-zinc-500">The smallest withdrawal is {money(s.minimumCents / 100)}.</p>
              <button type="button" onClick={() => open('/api/payouts/connect/dashboard')} disabled={sending} className="text-xs text-zinc-400 underline hover:text-white">Open my Stripe payout account</button>
            </form>}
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
