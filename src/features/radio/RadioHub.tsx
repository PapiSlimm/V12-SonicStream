import { Pause, Play, Radio, SkipForward } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { useTrack } from '../../context/TrackContext';
import { EmptyState, Loading, PageHeader, Panel } from '../../shared/ui/Page';
import { artistOf, useCatalogueTracks } from '../seo/catalogue';

const shuffle = <T,>(list: T[]): T[] => list.map(v => [Math.random(), v] as const).sort((a, b) => a[0] - b[0]).map(([, v]) => v);

/** Each station is a shuffle of real tracks in one genre. A station exists only when there is music for it. */
export const RadioHub = () => {
  const { data, loading, error } = useCatalogueTracks();
  const { currentTrack, isPlaying, togglePlay, nextTrack, playTrack, addToQueue, clearQueue } = useTrack();
  const tracks = data ?? [];
  const genres = [...new Set(tracks.map(t => t.genre).filter(Boolean))].sort() as string[];
  const stations = tracks.length ? [{ name: 'Everything', tracks }, ...genres.map(g => ({ name: g, tracks: tracks.filter(t => t.genre === g) }))] : [];

  const tuneIn = (list: any[]) => {
    const [first, ...rest] = shuffle(list);
    clearQueue();
    playTrack(first);
    rest.forEach(addToQueue);
  };

  return (
    <div className="space-y-8 py-8">
      <Meta title="Radio" description="Non-stop music from independent artists on SonicStream." />
      <PageHeader eyebrow="Radio" title="Non-stop independent music">Pick a station and we keep the music going.</PageHeader>
      {loading ? <Loading /> : !stations.length ? (
        <Panel><EmptyState icon={Radio} title={error ? 'Radio could not be loaded' : 'Radio goes on air with the first releases'} to="/for-artists" cta="Add your music" /></Panel>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {stations.map(s => (
            <button key={s.name} onClick={() => tuneIn(s.tracks)} className="group text-left bg-zinc-900/50 border border-white/5 rounded-3xl p-6 flex items-center justify-between gap-4 hover:border-emerald-500/40 transition-colors">
              <span><span className="block text-xl font-bold text-white">{s.name}</span><span className="text-sm text-zinc-400">{s.tracks.length} {s.tracks.length === 1 ? 'track' : 'tracks'}</span></span>
              <span className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center group-hover:scale-105 transition-transform"><Play size={18} fill="currentColor" /></span>
            </button>
          ))}
        </div>
      )}
      {currentTrack && (
        <Panel title="Playing now">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0"><p className="font-bold text-white truncate">{currentTrack.title}</p><p className="text-sm text-zinc-400 truncate">{artistOf(currentTrack)}</p></div>
            <div className="flex gap-3">
              <button onClick={togglePlay} aria-label={isPlaying ? 'Pause' : 'Play'} className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center">{isPlaying ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}</button>
              <button onClick={nextTrack} aria-label="Next track" className="w-12 h-12 rounded-full bg-white/10 text-white flex items-center justify-center"><SkipForward size={18} /></button>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
};
