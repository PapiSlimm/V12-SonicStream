import { useParams } from 'react-router-dom';
import { Calendar, MapPin, Ticket, User } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { EventSchema } from '../../components/SEO/JsonLd';
import { ShareButtons } from '../../components/social/ShareButtons';
import { Artwork, EmptyState, Loading, Panel, day, money } from '../../shared/ui/Page';
import { matches, useCatalogueEvents } from './catalogue';

export const EventSEOPage = () => {
  const { id } = useParams();
  const { data, loading, error } = useCatalogueEvents();
  const event = data?.find(e => matches(e, id));

  if (loading) return <Loading />;
  if (!event) return (
    <div className="py-16"><Meta title="Event not found" noIndex />
      <EmptyState icon={Calendar} title={error ? 'This page could not be loaded' : 'We could not find that event'} to="/discovery/events" cta="See upcoming events" />
    </div>
  );

  const url = `${window.location.origin}/events/${event.id}`;
  const where = [event.venue, event.city].filter(Boolean).join(', ');
  const price = Number(event.price);
  const facts = [
    { icon: Calendar, text: day(event.date) }, where && { icon: MapPin, text: where }, event.artistName && { icon: User, text: event.artistName },
    event.price != null && { icon: Ticket, text: price > 0 ? `${money(price)} per ticket` : 'Free entry' },
  ].filter(Boolean) as { icon: typeof Calendar; text: string }[];
  return (
    <div className="space-y-8 py-8">
      <Meta title={event.title} description={event.description || [event.title, day(event.date), where].filter(Boolean).join(' · ')} image={event.imageUrl || undefined} url={url} type="event" />
      {event.date && where && <EventSchema name={event.title} startDate={String(event.date)} locationName={event.venue || event.city} locationAddress={where} description={event.description || event.title} image={event.imageUrl || undefined} url={url} />}
      <Artwork src={event.imageUrl} alt={event.title} icon={Calendar} className="w-full aspect-[21/9] rounded-3xl" />
      <div className="space-y-5">
        <h1 className="text-4xl md:text-6xl font-black text-white tracking-tight break-words">{event.title}</h1>
        <ul className="flex flex-wrap gap-x-8 gap-y-3 text-zinc-300">{facts.map(f => <li key={f.text} className="flex items-center gap-2"><f.icon size={18} className="text-emerald-400" /> {f.text}</li>)}</ul>
        <ShareButtons url={url} title={event.title} />
      </div>
      {event.description && <Panel title="About this event"><p className="text-zinc-300 whitespace-pre-line">{event.description}</p></Panel>}
    </div>
  );
};
