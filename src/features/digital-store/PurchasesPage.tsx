import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CheckCircle, Download } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../components/ui/Toast';

type Purchase = Awaited<ReturnType<typeof api.commerce.sales.getBuyerSales>>[number];

/** Everything this member has bought, with the files. Also where Stripe sends people after paying. */
export const PurchasesPage = () => {
  const justPaid = useLocation().pathname.startsWith('/store/success');
  const [items, setItems] = useState<Purchase[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const tries = useRef(0);

  const load = useCallback(async () => {
    try { setItems((await api.commerce.sales.getBuyerSales()).filter((s) => s.status === 'completed' || s.status === 'refunded')); setFailed(false); }
    catch { setFailed(true); }
  }, []);
  // Stripe confirms the payment a moment after sending the buyer back, so look again a few times.
  useEffect(() => {
    void load();
    if (!justPaid) return;
    const t = setInterval(() => { if (++tries.current > 9) clearInterval(t); else void load(); }, 3000);
    return () => clearInterval(t);
  }, [load, justPaid]);

  const download = async (p: Purchase) => {
    setBusy(p.productId);
    try {
      const links = p.productName ? (await api.commerce.products.getDownload(p.productId)).links : [await api.commerce.sales.getTrackDownload(p.trackId!)];
      for (const l of links) { const a = document.createElement('a'); a.href = l.url; a.download = l.title; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
    } catch (e: any) { toast.error(e?.message || 'The download did not start. Please try again.'); }
    finally { setBusy(''); }
  };

  return (
    <div className="max-w-4xl mx-auto px-6 py-12 space-y-8">
      {justPaid && (
        <p className="flex items-center gap-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-4 text-emerald-200">
          <CheckCircle size={22} /> Thank you. Your purchase appears here as soon as the payment is confirmed.
        </p>
      )}
      <h1 className="text-3xl font-black text-white">Your purchases</h1>
      {failed && <p className="text-amber-300">Your purchases did not load. <button className="underline" onClick={() => void load()}>Try again</button></p>}
      {!items && !failed && <p className="text-zinc-400">Loading…</p>}
      {items?.length === 0 && <p className="text-zinc-400">Nothing here yet. <Link to="/marketplace" className="text-emerald-400 underline">Look around the marketplace</Link></p>}
      <ul className="space-y-3">
        {items?.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-zinc-900 border border-white/10 p-5">
            <div>
              <p className="font-bold text-white">{p.productName || p.trackTitle || 'Item'}</p>
              <p className="text-sm text-zinc-400">${Number(p.amount).toFixed(2)} · {new Date(p.createdAt).toLocaleDateString()}{p.status === 'refunded' && ' · Refunded'}</p>
            </div>
            {p.status === 'completed' && (p.productName ? /^digital/.test(p.productKind || '') : !!p.trackId) && (
              <button onClick={() => void download(p)} disabled={busy === p.productId} className="flex items-center gap-2 rounded-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-2.5 font-bold text-white">
                <Download size={16} /> {busy === p.productId ? 'Getting your file…' : 'Download'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
