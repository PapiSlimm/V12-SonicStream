import { Gift } from 'lucide-react';
import { useRemote } from '../../shared/ui/Page';

/** The founder offer with the real number of places left. It disappears by itself when they are gone. */
export const FounderOffer = ({ className = '' }: { className?: string }) => {
  const { data } = useRemote<{ total: number; left: number }>('/api/founders');
  if (!data?.left) return null;
  return (
    <div className={`inline-flex flex-col sm:flex-row items-center gap-x-5 gap-y-2 px-6 py-4 rounded-3xl bg-emerald-500/10 border border-emerald-500/30 text-center ${className}`}>
      <p className="flex items-center gap-2 font-bold text-white"><Gift size={18} className="text-emerald-400 shrink-0" /> Free full access for the first {data.total} founders</p>
      <p className="text-emerald-400 font-black tabular-nums">{data.left} {data.left === 1 ? 'spot' : 'spots'} left</p>
    </div>
  );
};
