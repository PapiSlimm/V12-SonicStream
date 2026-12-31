import { useState, useEffect } from 'react';
import { api } from '../../api';
import { Payout } from '../../types';
import { Check, X, DollarSign } from 'lucide-react';
import toast from 'react-hot-toast';

export const PayoutManagement = () => {
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchPayouts = async () => {
    try {
      const data = await api.admin.getPayoutRequests();
      setPayouts(data);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchPayouts();
  }, []);

  const [busy, setBusy] = useState(false);
  const handleAction = async (p: Payout, action: 'complete' | 'reject') => {
    let reference: string | undefined;
    if (action === 'complete' && p.oldRequest) {
      reference = window.prompt('This request is from before Stripe payouts. Pay it yourself first, then enter the payment reference:')?.trim();
      if (!reference) return;
    }
    setBusy(true);
    try {
      const { status } = await api.admin.processPayout(p.id, action, reference);
      if (action === 'reject') toast.success('Rejected. The money is back in their balance.');
      else if (status === 'completed') toast.success('Paid.');
      else if (status === 'pending') toast.error('Your Stripe balance is too low to send this yet. It is still waiting.');
      else if (status === 'processing') toast('Stripe has not confirmed this yet. It will be checked again automatically.');
      else toast.error('Stripe refused this payout. The money is back in their balance.');
    } catch (err: any) {
      toast.error(err?.message || 'That did not work. Please try again.');
    } finally {
      setBusy(false);
      await fetchPayouts();
    }
  };

  if (isLoading) return <div className="p-20 text-center animate-pulse">Loading payout requests...</div>;

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h2 className="text-3xl font-bold">Payout Requests</h2>
        <p className="text-zinc-500">Review and process artist withdrawal requests.</p>
      </header>

      <div className="space-y-4">
        <h3 className="font-bold px-2">Pending Payouts ({payouts.length})</h3>
        {payouts.length === 0 ? (
          <div className="p-12 text-center bg-zinc-900/30 border border-white/5 rounded-3xl text-zinc-500">
            No pending payout requests.
          </div>
        ) : (
          payouts.map((p) => (
            <div key={p.id} className="bg-zinc-900/50 border border-white/5 p-6 rounded-3xl flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-emerald-500/10 rounded-xl flex items-center justify-center">
                  <DollarSign size={20} className="text-emerald-500" />
                </div>
                <div>
                  <p className="font-bold">${(p.amountCents / 100).toFixed(2)}</p>
                  <p className="text-xs text-zinc-400">{p.userName || 'Creator'} • {p.email}{p.status === 'fraud_review_hold' ? ' • Flagged for review' : p.status === 'processing' ? ' • Waiting for Stripe' : ''}</p>
                  <p className="text-xs text-zinc-500">Requested on {new Date(p.requestedAt).toLocaleDateString()}</p>
                </div>
              </div>
              <div className="flex gap-3">
                <button 
                  onClick={() => handleAction(p, 'reject')}
                  disabled={busy || p.status === 'processing'}
                  className="p-2 bg-red-500/10 text-red-500 rounded-xl hover:bg-red-500 hover:text-white transition-all"
                  title="Reject Payout"
                >
                  <X size={18} />
                </button>
                <button 
                  onClick={() => handleAction(p, 'complete')}
                  disabled={busy || p.status === 'processing'}
                  className="px-4 py-2 bg-zinc-700 text-white rounded-xl text-xs font-bold hover:bg-zinc-600 transition-all flex items-center gap-2"
                >
                  <Check size={16} />
                  {p.oldRequest ? 'Record payment' : 'Send payout'}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
