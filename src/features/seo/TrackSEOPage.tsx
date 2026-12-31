import { Link, useParams } from 'react-router-dom';
import { Music, Play } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { MusicRecordingSchema } from '../../components/SEO/JsonLd';
import { ShareButtons } from '../../components/social/ShareButtons';
import { useTrack } from '../../context/TrackContext';
import { Artwork, EmptyState, Loading, Panel } from '../../shared/ui/Page';
import { TrackRow, artistOf, matches, slugify, useCatalogueTracks } from './catalogue';

export const TrackSEOPage = () => {
  const { slug } = useParams();
  const { playTrack } = useTrack();
  const { data, loading, error } = useCatalogueTracks();
  const track = data?.find(t => matches(t, slug));

  if (loading) return <Loading />;
  if (!track) return (
    <div className="py-16"><Meta title="Track not found" noIndex />
      <EmptyState icon={Music} title={error ? 'This page could not be loaded' : 'We could not find that track'} to="/search" cta="Search SonicStream" />
    </div>
  );

  const by = artistOf(track);
  const url = `${window.location.origin}/tracks/${track.id}`;
  const more = (data ?? []).filter(t => t.id !== track.id && (artistOf(t) === by || (track.genre && t.genre === track.genre))).slice(0, 6);
  return (
    <div className="space-y-8 py-8">
      <Meta title={`${track.title} by ${by}`} description={track.description || `Listen to ${track.title} by ${by} on SonicStream.`} image={track.coverUrl || undefined} url={url} type="music.song" artist={by} />
      <MusicRecordingSchema name={track.title} url={url} artistName={by} image={track.coverUrl || undefined} />
      <header className="flex flex-col md:flex-row md:items-end gap-8">
        <Artwork src={track.coverUrl} alt={track.title} icon={Music} className="w-64 h-64 rounded-3xl shrink-0" />
        <div className="space-y-5 min-w-0">
          <h1 className="text-4xl md:text-6xl font-black text-white tracking-tight break-words">{track.title}</h1>
          <Link to={`/artists/${track.artistId ?? slugify(by)}`} className="text-xl text-zinc-300 hover:text-emerald-400">{by}</Link>
          {track.genre && <p className="text-zinc-500">{track.genre}</p>}
          <div className="flex flex-wrap items-center gap-4">
            <button onClick={() => playTrack(track)} className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200 transition-colors"><Play size={18} fill="currentColor" /> Play</button>
            <ShareButtons url={url} title={`${track.title} by ${by}`} />
          </div>
        </div>
      </header>
      {track.description && <Panel title="About"><p className="text-zinc-300 whitespace-pre-line">{track.description}</p></Panel>}
      {track.lyrics && <Panel title="Lyrics"><p className="text-zinc-300 whitespace-pre-line">{track.lyrics}</p></Panel>}
      {more.length > 0 && <Panel title="More to hear"><ul>{more.map(t => <TrackRow key={t.id} track={t} />)}</ul></Panel>}
    </div>
  );
};
