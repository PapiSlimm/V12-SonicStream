/** Shared by the public pages: real artists, tracks and events, or an honest gap. */
import { Link } from 'react-router-dom';
import { Play, Music, Users, Calendar, MapPin } from 'lucide-react';
import type { Track } from '../../types';
import { useTrack } from '../../context/TrackContext';
import { Artwork, day, useRemote } from '../../shared/ui/Page';

export const slugify = (s: unknown) => String(s ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const words = (s = '') => s.split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
export const matches = (item: any, slug?: string) => String(item.id) === slug || slugify(item.title ?? item.name) === slug;
export const artistOf = (t: any): string => t.displayArtistName || t.artistName || 'SonicStream artist';

export const useCatalogueTracks = () => useRemote<any[]>('/api/tracks');
export const useCatalogueArtists = () => useRemote<any[]>('/api/bookings/artists');
export const useCatalogueEvents = () => useRemote<any[]>('/api/events');
export const upcoming = (events: any[] | null) => (events ?? []).filter(e => !e.date || new Date(e.date).getTime() > Date.now() - 86_400_000);

export const TrackRow = ({ track, rank }: { track: any; rank?: number }) => {
  const { playTrack } = useTrack();
  return (
    <li className="flex items-center gap-4 p-3 rounded-2xl hover:bg-white/5 transition-colors">
      {rank && <span className="w-8 text-center font-black text-zinc-500 tabular-nums">{rank}</span>}
      <Artwork src={track.coverUrl} alt={track.title} icon={Music} className="w-14 h-14 rounded-xl shrink-0" />
      <div className="min-w-0 flex-1">
        <Link to={`/tracks/${track.id}`} className="block font-bold text-white truncate hover:text-emerald-400">{track.title}</Link>
        <p className="text-sm text-zinc-400 truncate">{artistOf(track)}{track.genre ? ` · ${track.genre}` : ''}</p>
      </div>
      {Number(track.plays) > 0 && <span className="text-sm text-zinc-500 tabular-nums">{Number(track.plays).toLocaleString()} plays</span>}
      <button onClick={() => playTrack(track as Track)} aria-label={`Play ${track.title}`} className="w-11 h-11 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 transition-transform">
        <Play size={16} fill="currentColor" />
      </button>
    </li>
  );
};

export const ArtistTile = ({ artist }: { artist: any }) => (
  <Link to={`/artists/${artist.id}`} className="block bg-zinc-900/50 border border-white/5 rounded-3xl p-5 space-y-4 hover:border-emerald-500/40 transition-colors">
    <Artwork src={artist.imageUrl || artist.avatarUrl} alt={artist.name} icon={Users} className="w-full aspect-square rounded-2xl" />
    <div>
      <p className="font-bold text-white truncate">{artist.name}</p>
      <p className="text-sm text-zinc-400 truncate">{[artist.genre, artist.location || artist.city].filter(Boolean).join(' · ') || 'Artist'}</p>
    </div>
  </Link>
);

export const EventRow = ({ event }: { event: any }) => (
  <li>
    <Link to={`/events/${event.id}`} className="flex items-center gap-4 p-3 rounded-2xl hover:bg-white/5 transition-colors">
      <Artwork src={event.imageUrl} alt={event.title} icon={Calendar} className="w-20 h-14 rounded-xl shrink-0" />
      <div className="min-w-0">
        <p className="font-bold text-white truncate">{event.title}</p>
        <p className="text-sm text-zinc-400 truncate">{day(event.date)}</p>
        {(event.venue || event.city) && <p className="text-xs text-zinc-500 flex items-center gap-1 truncate"><MapPin size={12} /> {[event.venue, event.city].filter(Boolean).join(', ')}</p>}
      </div>
    </Link>
  </li>
);
