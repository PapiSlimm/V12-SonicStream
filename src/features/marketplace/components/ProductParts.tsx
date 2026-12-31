import { useState } from 'react';
import { Star, UploadCloud } from 'lucide-react';
import { api } from '../../../api';
import { toast } from '../../../components/ui/Toast';

export const sellerOf = (p: { brandName?: string; sellerName?: string }) => p.brandName || p.sellerName || 'a SonicStream creator';
export const PRODUCT_FILES = '.wav,.mp3,.flac,.m4a,.aac,.ogg,.aif,.aiff,.zip,.mp4,.mov,.jpg,.jpeg,.png';

/** Only reviews people really left. */
export const Stars = ({ count = 0, average = 0, size }: { count?: number; average?: number; size: number }) =>
  count ? (
    <div className="flex items-center gap-1" aria-label={`${average} out of 5 from ${count} reviews`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} className={i <= Math.round(average) ? 'text-emerald-500' : 'text-zinc-700'} fill="currentColor" />)}
      <span className="text-[10px] text-zinc-400 font-bold ml-1">({count})</span>
    </div>
  ) : <span className="text-[10px] text-zinc-500 font-bold">No reviews yet</span>;

/** Shown to a seller whose digital product has no file yet. */
export const AddFile = ({ productId, onAdded }: { productId: string; onAdded: () => void }) => {
  const [busy, setBusy] = useState(false);
  const add = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try { await api.commerce.products.uploadFile(productId, file); toast.success('File added. Your product is now on sale.'); onAdded(); }
    catch (e: any) { toast.error(e?.message || 'The file did not upload. Please try again.'); }
    finally { setBusy(false); }
  };
  return (
    <label className="block rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 cursor-pointer">
      <span className="font-bold flex items-center gap-2"><UploadCloud size={14} /> {busy ? 'Uploading…' : 'Add the file buyers will get'}</span>
      Not on sale yet. Only you can see this.
      <input type="file" accept={PRODUCT_FILES} className="sr-only" disabled={busy} onChange={(e) => void add(e.target.files?.[0])} />
    </label>
  );
};
