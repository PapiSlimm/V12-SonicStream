import { Link, useParams } from 'react-router-dom';
import { BarChart3, Music } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { EmptyState, Loading, PageHeader, Panel } from '../../shared/ui/Page';
import { TrackRow, useCatalogueTracks } from './catalogue';

export const PublicCharts = () => {
  const newest = useParams().type === 'new-arrivals';
  const { data, loading, error } = useCatalogueTracks();
  const tracks = [...(data ?? [])]
    .filter(t => newest || Number(t.plays) > 0)
    .sort((a, b) => newest ? new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime() : Number(b.plays) - Number(a.plays))
    .slice(0, 50);
  return (
    <div className="space-y-8 py-8">
      <Meta title={newest ? 'New arrivals' : 'Most played'} description="The most played and newest music from independent artists on SonicStream." />
      <PageHeader eyebrow="Charts" title={newest ? 'New arrivals' : 'Most played'}>Ranked by real plays on SonicStream.</PageHeader>
      <nav className="flex gap-3">
        {[['/charts/trending', 'Most played', !newest], ['/charts/new-arrivals', 'New arrivals', newest]].map(([to, label, on]) => (
          <Link key={String(to)} to={String(to)} className={`px-5 py-3 rounded-2xl text-sm font-bold transition-colors ${on ? 'bg-white text-black' : 'bg-white/5 text-zinc-300 hover:bg-white/10'}`}>{label}</Link>
        ))}
      </nav>
      {loading ? <Loading /> : (
        <Panel>
          {tracks.length ? <ol>{tracks.map((t, i) => <TrackRow key={t.id} track={t} rank={i + 1} />)}</ol>
            : <EmptyState icon={error ? Music : BarChart3} title={error ? 'The charts could not be loaded' : 'The first chart is wide open'} to="/for-artists" cta="Release your music">
              {!error && 'Rankings appear as soon as members start listening.'}
            </EmptyState>}
        </Panel>
      )}
    </div>
  );
};
