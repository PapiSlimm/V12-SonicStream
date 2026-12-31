import { Link, useLocation, useParams } from 'react-router-dom';
import { Calendar, Music, Users } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { EmptyState, Loading, PageHeader, Panel } from '../../shared/ui/Page';
import { ArtistTile, EventRow, TrackRow, slugify, upcoming, useCatalogueArtists, useCatalogueEvents, useCatalogueTracks, words } from './catalogue';

const LINKS = [['/discovery/creators', 'Artists'], ['/discovery/releases', 'New releases'], ['/discovery/events', 'Events'], ['/charts', 'Charts']];

export const DiscoveryHub = () => {
  const { city: raw, genre } = useParams();
  const { pathname } = useLocation();
  const city = raw && !['creators', 'cities'].includes(raw) ? raw : undefined;
  const kind = pathname.includes('/events') ? 'events' : /releases|trending/.test(pathname) || genre ? 'tracks' : 'artists';
  const artists = useCatalogueArtists(), tracks = useCatalogueTracks(), events = useCatalogueEvents();
  const source = { artists, tracks, events }[kind];
  const place = words(city), style = words(genre);

  const title = kind === 'events' ? `Upcoming events${place ? ` in ${place}` : ''}`
    : kind === 'tracks' ? `${style ? `${style} music` : 'New releases'}`
      : `Artists${place ? ` in ${place}` : ''}`;
  const inCity = (x: any) => !city || slugify(x.city || x.location).includes(city);
  const list = kind === 'events' ? upcoming(events.data).filter(inCity)
    : kind === 'tracks' ? (tracks.data ?? []).filter(t => !genre || slugify(t.genre).includes(genre)).sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
      : (artists.data ?? []).filter(inCity);
  const Icon = { artists: Users, tracks: Music, events: Calendar }[kind];

  return (
    <div className="space-y-8 py-8">
      <Meta title={title} description={`${title} on SonicStream, the home for independent artists and creators.`} noIndex={!source.loading && !list.length} />
      <PageHeader eyebrow="Discover" title={title} />
      <nav className="flex flex-wrap gap-3">
        {LINKS.map(([to, label]) => <Link key={to} to={to} className="px-5 py-3 rounded-2xl text-sm font-bold bg-white/5 text-zinc-300 hover:bg-white/10 transition-colors">{label}</Link>)}
      </nav>
      {source.loading ? <Loading /> : !list.length ? (
        <Panel>
          <EmptyState icon={Icon} title={source.error ? 'This page could not be loaded' : 'Nothing here yet'} to="/signup" cta="Be the first to join">
            {!source.error && 'SonicStream is welcoming its first artists and creators now.'}
          </EmptyState>
        </Panel>
      ) : kind === 'artists' ? <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-6">{list.map(a => <ArtistTile key={a.id} artist={a} />)}</div>
        : <Panel><ul>{list.map(x => kind === 'events' ? <EventRow key={x.id} event={x} /> : <TrackRow key={x.id} track={x} />)}</ul></Panel>}
    </div>
  );
};
