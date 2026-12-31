import { useState } from 'react';
import { Copy, Instagram, MessageSquareText, Sparkles, Video, type LucideIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import { generateGrowthContent } from '../../services/growthService';
import { EmptyState, PageHeader, Panel } from '../../shared/ui/Page';

const KINDS: { id: 'tiktok' | 'reels' | 'caption'; label: string; icon: LucideIcon }[] = [
  { id: 'tiktok', label: 'TikTok ideas', icon: Video }, { id: 'reels', label: 'Reels concepts', icon: Instagram }, { id: 'caption', label: 'Captions', icon: MessageSquareText },
];

export const GrowthTools = () => {
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');

  const write = async (kind: (typeof KINDS)[number]['id']) => {
    if (!context.trim()) { toast.error('Tell us what you are promoting first.'); return; }
    setBusy(true);
    try { setText((await generateGrowthContent(kind, context)) || ''); } catch (e: any) { toast.error(e?.message || 'Nothing could be written this time. Please try again.'); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Promote" title="Growth tools">Describe what you are releasing and get ideas and captions to post.</PageHeader>
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <Panel title="What are you promoting?">
          <textarea value={context} onChange={e => setContext(e.target.value)} rows={6} placeholder="A new track, a video, a merch drop…" aria-label="What are you promoting?"
            className="w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50" />
          <div className="flex flex-wrap gap-3">
            {KINDS.map(k => <button key={k.id} onClick={() => write(k.id)} disabled={busy} className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white/10 text-white font-bold hover:bg-white/20 disabled:opacity-50"><k.icon size={18} /> {k.label}</button>)}
          </div>
        </Panel>
        <Panel title="Your ideas" action={text ? <button onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('Copied.'))} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white text-black text-sm font-bold"><Copy size={16} /> Copy</button> : undefined}>
          {busy ? <p className="text-zinc-400">Writing…</p> : text ? <p className="text-zinc-200 whitespace-pre-wrap">{text}</p> : <EmptyState icon={Sparkles} title="Your ideas appear here" />}
        </Panel>
      </div>
    </div>
  );
};
