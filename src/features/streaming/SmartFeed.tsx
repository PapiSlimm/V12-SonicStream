import { useState } from 'react';
import { Music2 } from 'lucide-react';
import { EmptyState, Loading, PageHeader, Panel } from '../../shared/ui/Page';
import { TrackRow, useCatalogueTracks } from '../seo/catalogue';

export const SmartFeed = () => {
  const [view, setView] = useState<'new' | 'played'>('new');
  const { data, loading, error } = useCatalogueTracks();
  const tracks = [...(data ?? [])].sort((a, b) => view === 'played' ? Number(b.plays || 0) - Number(a.plays || 0) : new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()).slice(0, 30);
  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Listen" title="Your feed">Music from the artists on SonicStream.</PageHeader>
      <nav className="flex gap-3">
        {([['new', 'New'], ['played', 'Most played']] as const).map(([id, label]) => (
          <button key={id} onClick={() => setView(id)} className={`px-5 py-3 rounded-2xl text-sm font-bold transition-colors ${view === id ? 'bg-white text-black' : 'bg-white/5 text-zinc-300 hover:bg-white/10'}`}>{label}</button>
        ))}
      </nav>
      {loading ? <Loading /> : (
        <Panel>
          {tracks.length ? <ul>{tracks.map(t => <TrackRow key={t.id} track={t} />)}</ul>
            : <EmptyState icon={Music2} title={error ? 'Your feed could not be loaded' : 'No music here yet'} to={error ? undefined : '/dashboard/distribution'} cta="Release the first track" />}
        </Panel>
      )}
    </div>
  );
};
