import { useParams } from 'react-router-dom';
import { Calendar, Music, Users } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { MusicGroupSchema } from '../../components/SEO/JsonLd';
import { ShareButtons } from '../../components/social/ShareButtons';
import { Artwork, EmptyState, Loading, Panel } from '../../shared/ui/Page';
import { BookingRequest } from './BookingRequest';
import { EventRow, TrackRow, artistOf, matches, slugify, upcoming, useCatalogueArtists, useCatalogueEvents, useCatalogueTracks } from './catalogue';

export const ArtistSEOPage = () => {
  const { slug } = useParams();
  const artists = useCatalogueArtists();
  const tracks = useCatalogueTracks();
  const events = useCatalogueEvents();
  const artist = artists.data?.find(a => matches(a, slug));

  if (artists.loading) return <Loading />;
  if (!artist) return (
    <div className="py-16"><Meta title="Artist not found" noIndex />
      <EmptyState icon={Users} title={artists.error ? 'This page could not be loaded' : 'We could not find that artist'} to="/search" cta="Search SonicStream" />
    </div>
  );

  const mine = (tracks.data ?? []).filter(t => String(t.artistId) === String(artist.id) || slugify(artistOf(t)) === slugify(artist.name));
  const shows = upcoming(events.data).filter(e => String(e.artistId) === String(artist.id) || (artist.userId && e.organizerId === artist.userId));
  const image = artist.imageUrl || artist.avatarUrl;
  const url = `${window.location.origin}/artists/${artist.id}`;
  const about = [artist.genre, artist.location || artist.city].filter(Boolean).join(' · ');

  return (
    <div className="space-y-8 py-8">
      <Meta title={artist.name} description={artist.bio || `${artist.name} on SonicStream.`} image={image || undefined} url={url} type="profile" />
      <MusicGroupSchema name={artist.name} description={artist.bio || undefined} image={image || undefined} url={url} genre={artist.genre || undefined} location={artist.location || undefined} />
      <header className="flex flex-col md:flex-row md:items-end gap-8">
        <Artwork src={image} alt={artist.name} icon={Users} className="w-48 h-48 rounded-3xl shrink-0" />
        <div className="space-y-4 min-w-0">
          <h1 className="text-5xl md:text-6xl font-black text-white tracking-tight break-words">{artist.name}</h1>
          {about && <p className="text-zinc-400">{about}</p>}
          <ShareButtons url={url} title={`${artist.name} on SonicStream`} />
        </div>
      </header>
      {artist.bio && <Panel title="About"><p className="text-zinc-300 whitespace-pre-line">{artist.bio}</p></Panel>}
      <BookingRequest artist={artist} />
      <Panel title="Music">{mine.length ? <ul>{mine.map(t => <TrackRow key={t.id} track={t} />)}</ul> : <EmptyState icon={Music} title="No releases yet" />}</Panel>
      <Panel title="Upcoming events">{shows.length ? <ul>{shows.map(e => <EventRow key={e.id} event={e} />)}</ul> : <EmptyState icon={Calendar} title="No upcoming events" />}</Panel>
    </div>
  );
};
